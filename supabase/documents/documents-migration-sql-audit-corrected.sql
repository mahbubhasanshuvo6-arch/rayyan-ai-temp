-- Documents Migration SQL — CORRECTED version (Independent Security Audit, 2026-12-07)
-- Source: hidden_files/documents-implementation-plan.md, lines 63-106 ("Exact Migration SQL")
-- Target: Preview Supabase project yykeusyzjmdguimyztkj ONLY.
-- DO NOT APPLY without MD's explicit approval. Read-only audit artifact — no change was made to the live DB.
--
-- Changes vs the original SQL (audit findings F1–F7):
--   [F1] ADD CONSTRAINT documents_id_user_id_key wrapped in a DO block.
--        Reason: PostgreSQL has no ADD CONSTRAINT IF NOT EXISTS; the original fails on re-run
--        ("constraint already exists"), breaking idempotency. (Medium)
--   [F2] CREATE POLICY dc_select_own wrapped in a DO block.
--        Reason: PostgreSQL has no CREATE POLICY IF NOT EXISTS; the original fails on re-run
--        ("policy already exists"), breaking idempotency. (Medium)
--   [F3] documents grants changed to REVOKE ALL + GRANT SELECT.
--        Reason: the original REVOKE (INSERT/UPDATE/DELETE/TRUNCATE) left authenticated with
--        REFERENCES, TRIGGER and MAINTAIN (relacl was arwdDxtm), so "SELECT only" was not true.
--        (Medium — least-privilege gap; TRIGGER is the most sensitive residual privilege.)
--   [F4] documents_user_sha_idx changed to a UNIQUE index on (user_id, file_sha256, file_name).
--        Reason: the original was a NON-UNIQUE index on (user_id, file_sha256), so two concurrent
--        uploads of the same file (same hash + same name) could both pass the function's SELECT
--        dedup check and both INSERT, creating duplicate rows. The client_upload_id path was
--        protected by a unique index; the file_sha256 path was not. (Medium — race condition.)
--        NOTE: the function does not currently catch PostgreSQL unique-violation 23505; on a
--        concurrent duplicate it will return 500 instead of a clean duplicate:true. The unique
--        index still prevents the duplicate row (data integrity). The function should be updated
--        to catch 23505 and return the existing document — a separate function fix, not SQL.
--   [F5] Removed 3 redundant / low-value indexes:
--        - documents_user_idx (user_id): subsumed by existing idx_documents_user (user_id, created_at DESC).
--        - documents_created_idx (created_at DESC): RLS always filters by user_id, so a
--          created_at-only index is never the driving index.
--        - document_chunks_doc_idx (document_id): subsumed by UNIQUE(document_id, chunk_index).
--        (Low — index maintenance overhead only; removing them changes no behavior.)
--   [F6] Wrapped the whole script in BEGIN / COMMIT.
--        Reason: atomicity. If any statement fails midway, the entire migration rolls back
--        instead of leaving a partially-migrated schema. (Low)
--   [F7] Added CHECK constraints on document_chunks (chunk_index >= 0, total_chunks >= 1,
--        chunk_index < total_chunks) — defense-in-depth; the function already guarantees these.
--        (Low — hardening only.)
--   [F8] Privilege hardening (ChatGPT preflight, 2026-12-08): document_chunks grants changed
--        to REVOKE ALL + GRANT SELECT, and anon explicitly revoked on documents and
--        document_chunks. Reason: live pg_default_acl grants anon/authenticated/service_role
--        = arwdDxtm on every new table in public schema, so the old REVOKE (INSERT/UPDATE/
--        DELETE/TRUNCATE) left authenticated with REFERENCES, TRIGGER, MAINTAIN on
--        document_chunks, and anon was never revoked at all. RLS does not restrict
--        REFERENCES/TRIGGER/MAINTAIN. service_role keeps its default privileges (the Edge
--        Function needs them). (Medium — least-privilege gap; same class as F3.)
-- No DROP, TRUNCATE or DELETE. Additive only. No other schema or project is touched.

BEGIN;

-- 1. Extend documents
ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '';
ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS chunk_count int NOT NULL DEFAULT 0;
ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS error_message text;
ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS client_upload_id uuid;
ALTER TABLE public.documents ADD COLUMN IF NOT EXISTS file_sha256 text;
UPDATE public.documents SET title = regexp_replace(file_name, '\.[^.]*$', '') WHERE title = '';
-- [F1] UNIQUE(id, user_id) — required so the composite FK in document_chunks can reference it.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'documents_id_user_id_key'
      AND conrelid = 'public.documents'::regclass
  ) THEN
    ALTER TABLE public.documents ADD CONSTRAINT documents_id_user_id_key UNIQUE (id, user_id);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS documents_user_client_upload_idx ON public.documents (user_id, client_upload_id) WHERE client_upload_id IS NOT NULL;
-- [F4] UNIQUE content-dedup index (was a non-unique index on (user_id, file_sha256)).
CREATE UNIQUE INDEX IF NOT EXISTS documents_user_sha_idx ON public.documents (user_id, file_sha256, file_name) WHERE file_sha256 IS NOT NULL;
-- [F5] documents_user_idx and documents_created_idx removed (see header).

-- 2. Least-privilege grants on documents (client: SELECT only)
-- [F3] REVOKE ALL then GRANT SELECT — the only way to guarantee SELECT-only.
REVOKE ALL ON public.documents FROM authenticated;
GRANT SELECT ON public.documents TO authenticated;
-- [F8] anon explicitly revoked — live pg_default_acl would grant anon arwdDxtm on a
--      recreated table; "anon gets nothing" must be enforced, not assumed.
REVOKE ALL ON public.documents FROM anon;
-- (documents_own RLS policy stays as-is; anon gets nothing.)

-- 3. document_chunks
CREATE TABLE IF NOT EXISTS public.document_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  chunk_index int NOT NULL CHECK (chunk_index >= 0),
  total_chunks int NOT NULL CHECK (total_chunks >= 1),
  title text NOT NULL,
  content text NOT NULL,
  source text NOT NULL,
  category text NOT NULL DEFAULT 'document-chunk',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, chunk_index),
  CHECK (chunk_index < total_chunks),
  FOREIGN KEY (document_id, user_id) REFERENCES public.documents(id, user_id) ON DELETE CASCADE
);
ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;
-- [F2] CREATE POLICY wrapped in a DO block (no IF NOT EXISTS support).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'document_chunks' AND policyname = 'dc_select_own') THEN
    CREATE POLICY dc_select_own ON public.document_chunks FOR SELECT TO authenticated USING (auth.uid() = user_id);
  END IF;
END $$;
-- [F8] REVOKE ALL (not just INSERT/UPDATE/DELETE/TRUNCATE) from anon + authenticated,
--      then GRANT SELECT to authenticated only. The old REVOKE left authenticated with
--      REFERENCES, TRIGGER, MAINTAIN, and anon was never revoked (live pg_default_acl
--      grants anon arwdDxtm on new tables). RLS does not restrict REFERENCES/TRIGGER/
--      MAINTAIN. service_role keeps its default privileges (Edge Function needs them).
REVOKE ALL ON public.document_chunks FROM anon, authenticated;
GRANT SELECT ON public.document_chunks TO authenticated;
-- [F5] document_chunks_doc_idx removed (redundant with UNIQUE(document_id, chunk_index)).
CREATE INDEX IF NOT EXISTS document_chunks_user_idx ON public.document_chunks (user_id);

-- 4. Private storage bucket (no storage.objects policies — client never calls Storage directly)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('user-documents', 'user-documents', false, 5242880, ARRAY['application/pdf','text/plain'])
ON CONFLICT (id) DO UPDATE SET public = EXCLUDED.public, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

COMMIT;
-- No status CHECK change (existing documents_status_check already allows uploaded/processing/ready/failed).
-- No storage.objects policy (RLS default-deny; function uses service-role).
