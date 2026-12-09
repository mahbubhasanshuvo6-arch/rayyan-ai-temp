-- ============================================================================
-- Documents RPC Migration — Transaction-Safe Re-process + Delete (PROPOSAL)
-- Target: Preview Supabase project yykeusyzjmdguimyztkj ONLY.
-- DO NOT APPLY without MD's explicit approval. Read-only design artifact.
-- Apply AFTER the Corrected Migration SQL
--   (hidden_files/documents-migration-sql-audit-corrected.sql),
-- because the RPCs reference public.documents / public.document_chunks and the
-- UNIQUE(id, user_id) constraint created there.
--
-- Creates (all additive, no DROP, no existing data modified):
--   1. documents.delete_claimed_at  — lifecycle lock for Delete vs Re-process.
--   2. public.storage_orphan_outbox — TRANSACTIONAL orphan outbox.
--      The re-process RPC inserts the old-file deletion record in the SAME
--      transaction as the row update, so it is never lost even if the Edge
--      Function crashes immediately after commit. A cleanup worker processes
--      pending rows. (Supersedes the earlier `storage_orphans` proposal,
--      which was only written by the Edge Function AFTER a failed deletion.)
--   3. public.upload_operations — temporary upload operation tracking.
--      State machine: pending -> processing -> committed, or -> cleaning -> cleaned.
--      The final RPC marks committed in the SAME transaction as documents/chunks.
--      A cleanup RPC row-locks and claims only stale, unreferenced operations.
--   4. public.reprocess_document(...) — atomic re-process swap.
--   5. public.insert_document_with_chunks(...) — atomic new-upload insert.
--   6. public.claim_document_for_delete(...) — Delete claim (phase 1).
--   7. public.finalize_document_delete(...) — Delete finalize (phase 2).
--
-- SECURITY: All RPCs are SECURITY INVOKER (MD's preference). They run as the
-- caller, which is always service_role when invoked from the Edge Function
-- (the function uses the service-role key). service_role bypasses RLS, so the
-- writes succeed. EXECUTE is granted ONLY to service_role (revoked from
-- PUBLIC), so no client role can call them directly. Ownership is verified
-- explicitly inside every RPC (SELECT ... FOR UPDATE with user_id), so the
-- functions are safe even if the caller were less privileged. SET
-- search_path = public prevents search_path hijacking. If SECURITY INVOKER
-- ever proves unworkable, the fallback is SECURITY DEFINER with the same
-- SET search_path = public and the same EXECUTE grants (see the earlier
-- review's hardened DEFINER design).
--
-- PRIVILEGE HARDENING (2026-12-08, ChatGPT preflight): storage_orphan_outbox and
-- upload_operations now REVOKE ALL from anon + authenticated. Live pg_default_acl
-- grants anon/authenticated/service_role = arwdDxtm on new tables in public schema;
-- RLS default-deny blocks row access but not REFERENCES/TRIGGER/MAINTAIN.
-- service_role keeps its default privileges (Edge Function needs them).
-- ============================================================================

BEGIN;

-- 1. Lifecycle-lock column on documents (nullable = not claimed for deletion).
ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS delete_claimed_at timestamptz;

-- 2. Transactional orphan outbox.
CREATE TABLE IF NOT EXISTS public.storage_orphan_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_path text NOT NULL,
  document_id uuid,
  user_id uuid,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolution_note text,
  claimed_at timestamptz
);
ALTER TABLE public.storage_orphan_outbox ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
ALTER TABLE public.storage_orphan_outbox ENABLE ROW LEVEL SECURITY;
-- No policy for authenticated/anon (default-deny). service_role bypasses RLS.
-- (No GRANT to authenticated/anon. Only the Edge Function via service-role
--  writes/reads this table.)
-- [Privilege hardening, 2026-12-08 ChatGPT preflight] REVOKE ALL from anon +
-- authenticated. Live pg_default_acl grants anon/authenticated/service_role =
-- arwdDxtm on new tables in public schema, so without this both would hold full
-- privileges. RLS default-deny blocks row access, but does NOT restrict
-- REFERENCES/TRIGGER/MAINTAIN. service_role keeps its default privileges.
REVOKE ALL ON public.storage_orphan_outbox FROM anon, authenticated;
CREATE INDEX IF NOT EXISTS storage_orphan_outbox_unresolved_idx
  ON public.storage_orphan_outbox (created_at) WHERE resolved_at IS NULL;

-- 3. Temporary upload operation tracking.
CREATE TABLE IF NOT EXISTS public.upload_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_path text NOT NULL,
  document_id uuid,
  user_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  error_message text
);
ALTER TABLE public.upload_operations DROP CONSTRAINT IF EXISTS upload_operations_status_check;
ALTER TABLE public.upload_operations
  ADD CONSTRAINT upload_operations_status_check
  CHECK (status IN ('pending', 'processing', 'cleaning', 'committed', 'cleaned', 'blocked'));
ALTER TABLE public.upload_operations ENABLE ROW LEVEL SECURITY;
-- No policy for authenticated/anon (default-deny). service_role bypasses RLS.
-- [Privilege hardening, 2026-12-08 ChatGPT preflight] Same as storage_orphan_outbox:
-- REVOKE ALL from anon + authenticated (live pg_default_acl grants arwdDxtm).
-- service_role keeps its default privileges.
REVOKE ALL ON public.upload_operations FROM anon, authenticated;
CREATE INDEX IF NOT EXISTS upload_operations_pending_idx
  ON public.upload_operations (updated_at)
  WHERE status IN ('pending', 'processing', 'cleaning');

-- 4. RPC: atomically re-process a document (ONE transaction).
--    - Locks the row (FOR UPDATE): verifies ownership AND serializes
--      concurrent re-processes AND concurrent delete claims on this document.
--    - Refuses if the document is claimed for deletion (lifecycle lock).
--    - Strict chunk validation (non-empty array, sequential 0..N-1 index,
--      total_chunks == N, all required fields non-empty).
--    - Requires a valid server-computed SHA-256 (64 lowercase hex chars).
--    - Does NOT touch client_upload_id (MD: re-process must not change it —
--      it is the idempotency key of the ORIGINAL upload).
--    - Deletes old chunks, inserts new chunks, updates the row to
--      status='ready'. Any failure rolls the whole transaction back.
--    - Inserts the old-file deletion into the transactional outbox in the
--      SAME transaction, and returns the outbox id + old path so the caller
--      can delete the file after commit and mark the outbox row resolved.
CREATE OR REPLACE FUNCTION public.reprocess_document(
  p_document_id uuid,
  p_user_id uuid,
  p_upload_operation_id uuid,
  p_title text,
  p_file_name text,
  p_file_type text,
  p_size_bytes bigint,
  p_storage_path text,
  p_file_sha256 text,
  p_extracted_text text,
  p_chunks jsonb
)
RETURNS TABLE (
  document_id uuid,
  chunk_count int,
  status text,
  old_storage_path text,
  orphan_outbox_id uuid
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_old_storage_path text;
  v_delete_claimed_at timestamptz;
  v_chunk_count int;
  v_distinct int;
  v_min_idx int;
  v_max_idx int;
  v_orphan_outbox_id uuid;
BEGIN
  -- 1. Lock the row + verify ownership (serializes concurrent operations).
  SELECT d.storage_path, d.delete_claimed_at
    INTO v_old_storage_path, v_delete_claimed_at
  FROM public.documents d
  WHERE d.id = p_document_id AND d.user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'document_not_found_or_forbidden' USING ERRCODE = 'P0001';
  END IF;
  -- Lifecycle lock: a document claimed for deletion cannot be re-processed.
  IF v_delete_claimed_at IS NOT NULL THEN
    RAISE EXCEPTION 'document_is_being_deleted' USING ERRCODE = 'P0001';
  END IF;

  -- 2. Server-side hash must be a valid SHA-256 hex string (never client-trusted).
  IF p_file_sha256 IS NULL OR p_file_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'file_sha256 must be a 64-character lowercase hex string (server-computed)' USING ERRCODE = 'P0001';
  END IF;

  -- 3. Strict chunk validation.
  IF p_chunks IS NULL OR jsonb_typeof(p_chunks) <> 'array' OR jsonb_array_length(p_chunks) = 0 THEN
    RAISE EXCEPTION 'chunks_must_be_a_non_empty_array' USING ERRCODE = 'P0001';
  END IF;
  v_chunk_count := jsonb_array_length(p_chunks);
  -- Required fields present and non-empty on every chunk.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_chunks) AS c
    WHERE c->>'title' IS NULL OR c->>'title' = ''
       OR c->>'content' IS NULL OR c->>'content' = ''
       OR c->>'source' IS NULL OR c->>'source' = ''
       OR c->>'category' IS NULL OR c->>'category' = ''
       OR c->>'chunk_index' IS NULL OR c->>'total_chunks' IS NULL
  ) THEN
    RAISE EXCEPTION 'each chunk must have title, content, source, category, chunk_index, total_chunks' USING ERRCODE = 'P0001';
  END IF;
  -- total_chunks must equal the number of chunks.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_chunks) AS c
    WHERE (c->>'total_chunks')::int <> v_chunk_count
  ) THEN
    RAISE EXCEPTION 'total_chunks must equal the number of chunks' USING ERRCODE = 'P0001';
  END IF;
  -- chunk_index must be sequential 0..N-1 with no gaps or duplicates.
  SELECT count(*), count(DISTINCT (c->>'chunk_index')::int),
         min((c->>'chunk_index')::int), max((c->>'chunk_index')::int)
    INTO v_chunk_count, v_distinct, v_min_idx, v_max_idx
  FROM jsonb_array_elements(p_chunks) AS c;
  IF v_distinct <> v_chunk_count OR v_min_idx <> 0 OR v_max_idx <> v_chunk_count - 1 THEN
    RAISE EXCEPTION 'chunk_index must be sequential 0..N-1 with no gaps or duplicates' USING ERRCODE = 'P0001';
  END IF;
  -- (v_chunk_count is the array length; re-derive it to be explicit.)
  v_chunk_count := jsonb_array_length(p_chunks);

  -- 4. Delete old chunks.
  DELETE FROM public.document_chunks WHERE document_id = p_document_id;

  -- 5. Insert new chunks.
  INSERT INTO public.document_chunks
    (document_id, user_id, chunk_index, total_chunks, title, content, source, category)
  SELECT
    p_document_id,
    p_user_id,
    (c->>'chunk_index')::int,
    (c->>'total_chunks')::int,
    c->>'title',
    c->>'content',
    c->>'source',
    c->>'category'
  FROM jsonb_array_elements(p_chunks) AS c;

  -- 6. Update the documents row (the commit point for metadata).
  --    NOTE: client_upload_id is deliberately NOT updated here (MD).
  UPDATE public.documents
  SET title = p_title,
      file_name = p_file_name,
      file_type = p_file_type,
      size_bytes = p_size_bytes,
      storage_path = p_storage_path,
      file_sha256 = p_file_sha256,
      extracted_text = p_extracted_text,
      chunk_count = v_chunk_count,
      status = 'ready',
      error_message = NULL,
      updated_at = now()
  WHERE id = p_document_id AND user_id = p_user_id;

  -- 7. Transactional orphan outbox: record the old-file deletion in the SAME
  --    transaction, so it survives an Edge Function crash right after commit.
  v_orphan_outbox_id := NULL;
  IF v_old_storage_path IS NOT NULL AND v_old_storage_path <> p_storage_path THEN
    INSERT INTO public.storage_orphan_outbox (storage_path, document_id, user_id, reason)
    VALUES (v_old_storage_path, p_document_id, p_user_id, 'old_file_after_reprocess')
    RETURNING id INTO v_orphan_outbox_id;
  END IF;

  UPDATE public.upload_operations
  SET document_id = p_document_id, status = 'committed', updated_at = now()
  WHERE id = p_upload_operation_id AND user_id = p_user_id AND status = 'processing';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'upload_operation_not_claimed' USING ERRCODE = 'P0001';
  END IF;

  RETURN QUERY SELECT p_document_id, v_chunk_count, 'ready'::text, v_old_storage_path, v_orphan_outbox_id;
END;
$$;

REVOKE ALL ON FUNCTION public.reprocess_document(uuid, uuid, uuid, text, text, text, bigint, text, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reprocess_document(uuid, uuid, uuid, text, text, text, bigint, text, text, text, jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reprocess_document(uuid, uuid, uuid, text, text, text, bigint, text, text, text, jsonb) TO service_role;

-- 5. RPC: atomically insert a NEW document + chunks (new uploads).
--    Same atomicity. A unique-violation (23505) rolls back and propagates
--    to the caller, which handles it as a duplicate (by constraint name).
CREATE OR REPLACE FUNCTION public.insert_document_with_chunks(
  p_user_id uuid,
  p_title text,
  p_file_name text,
  p_file_type text,
  p_size_bytes bigint,
  p_storage_path text,
  p_file_sha256 text,
  p_client_upload_id uuid,
  p_upload_operation_id uuid,
  p_extracted_text text,
  p_chunks jsonb
)
RETURNS TABLE (document_id uuid, chunk_count int, status text)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_document_id uuid;
  v_chunk_count int;
  v_distinct int;
  v_min_idx int;
  v_max_idx int;
BEGIN
  IF p_file_sha256 IS NULL OR p_file_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'file_sha256 must be a 64-character lowercase hex string (server-computed)' USING ERRCODE = 'P0001';
  END IF;
  IF p_chunks IS NULL OR jsonb_typeof(p_chunks) <> 'array' OR jsonb_array_length(p_chunks) = 0 THEN
    RAISE EXCEPTION 'chunks_must_be_a_non_empty_array' USING ERRCODE = 'P0001';
  END IF;
  v_chunk_count := jsonb_array_length(p_chunks);
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_chunks) AS c
    WHERE c->>'title' IS NULL OR c->>'title' = ''
       OR c->>'content' IS NULL OR c->>'content' = ''
       OR c->>'source' IS NULL OR c->>'source' = ''
       OR c->>'category' IS NULL OR c->>'category' = ''
       OR c->>'chunk_index' IS NULL OR c->>'total_chunks' IS NULL
  ) THEN
    RAISE EXCEPTION 'each chunk must have title, content, source, category, chunk_index, total_chunks' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_chunks) AS c
    WHERE (c->>'total_chunks')::int <> v_chunk_count
  ) THEN
    RAISE EXCEPTION 'total_chunks must equal the number of chunks' USING ERRCODE = 'P0001';
  END IF;
  SELECT count(*), count(DISTINCT (c->>'chunk_index')::int),
         min((c->>'chunk_index')::int), max((c->>'chunk_index')::int)
    INTO v_chunk_count, v_distinct, v_min_idx, v_max_idx
  FROM jsonb_array_elements(p_chunks) AS c;
  IF v_distinct <> v_chunk_count OR v_min_idx <> 0 OR v_max_idx <> v_chunk_count - 1 THEN
    RAISE EXCEPTION 'chunk_index must be sequential 0..N-1 with no gaps or duplicates' USING ERRCODE = 'P0001';
  END IF;
  v_chunk_count := jsonb_array_length(p_chunks);

  INSERT INTO public.documents
    (user_id, title, file_name, file_type, size_bytes, storage_path, status,
     client_upload_id, file_sha256, extracted_text, chunk_count)
  VALUES
    (p_user_id, p_title, p_file_name, p_file_type, p_size_bytes, p_storage_path, 'ready',
     p_client_upload_id, p_file_sha256, p_extracted_text, v_chunk_count)
  RETURNING id INTO v_document_id;

  INSERT INTO public.document_chunks
    (document_id, user_id, chunk_index, total_chunks, title, content, source, category)
  SELECT
    v_document_id,
    p_user_id,
    (c->>'chunk_index')::int,
    (c->>'total_chunks')::int,
    c->>'title',
    c->>'content',
    c->>'source',
    c->>'category'
  FROM jsonb_array_elements(p_chunks) AS c;

  UPDATE public.upload_operations
  SET document_id = v_document_id, status = 'committed', updated_at = now()
  WHERE id = p_upload_operation_id AND user_id = p_user_id AND status = 'processing';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'upload_operation_not_claimed' USING ERRCODE = 'P0001';
  END IF;

  RETURN QUERY SELECT v_document_id, v_chunk_count, 'ready'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.insert_document_with_chunks(uuid, text, text, text, bigint, text, text, uuid, uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.insert_document_with_chunks(uuid, text, text, text, bigint, text, text, uuid, uuid, text, jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insert_document_with_chunks(uuid, text, text, text, bigint, text, text, uuid, uuid, text, jsonb) TO service_role;

-- 6. RPC: claim a document for deletion (Delete phase 1 — lifecycle lock).
--    Locks the row (FOR UPDATE), verifies ownership, and marks the document
--    as claimed (delete_claimed_at). Idempotent: if already claimed, the
--    existing claim is returned so a retry can proceed. Once claimed, the
--    re-process RPC refuses the document (lifecycle lock), so a Delete and
--    a Re-process can never interleave on the same document.
CREATE OR REPLACE FUNCTION public.claim_document_for_delete(
  p_document_id uuid,
  p_user_id uuid
)
RETURNS TABLE (document_id uuid, storage_path text, delete_claimed_at timestamptz)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_storage_path text;
  v_claimed_at timestamptz;
BEGIN
  SELECT d.storage_path, d.delete_claimed_at
    INTO v_storage_path, v_claimed_at
  FROM public.documents d
  WHERE d.id = p_document_id AND d.user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'document_not_found_or_forbidden' USING ERRCODE = 'P0001';
  END IF;
  IF v_claimed_at IS NOT NULL THEN
    RETURN QUERY SELECT p_document_id, v_storage_path, v_claimed_at;
    RETURN;
  END IF;
  v_claimed_at := now();
  UPDATE public.documents SET delete_claimed_at = v_claimed_at
  WHERE id = p_document_id AND user_id = p_user_id;
  RETURN QUERY SELECT p_document_id, v_storage_path, v_claimed_at;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_document_for_delete(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_document_for_delete(uuid, uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_document_for_delete(uuid, uuid) TO service_role;

-- 7. RPC: finalize a claimed deletion (Delete phase 2).
--    Locks the row, verifies ownership, verifies the document was claimed,
--    and verifies the storage_path has not changed since the claim (a
--    re-process cannot change it while claimed, but this is defense in
--    depth). Then deletes the row (chunks cascade via the FK). If any check
--    fails, the row is NOT deleted.
CREATE OR REPLACE FUNCTION public.finalize_document_delete(
  p_document_id uuid,
  p_user_id uuid,
  p_claimed_storage_path text
)
RETURNS TABLE (document_id uuid)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_storage_path text;
  v_claimed_at timestamptz;
BEGIN
  SELECT d.storage_path, d.delete_claimed_at
    INTO v_storage_path, v_claimed_at
  FROM public.documents d
  WHERE d.id = p_document_id AND d.user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'document_not_found_or_forbidden' USING ERRCODE = 'P0001';
  END IF;
  IF v_claimed_at IS NULL THEN
    RAISE EXCEPTION 'document_not_claimed_for_delete' USING ERRCODE = 'P0001';
  END IF;
  IF v_storage_path IS DISTINCT FROM p_claimed_storage_path THEN
    RAISE EXCEPTION 'document_changed_since_claim' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM public.documents WHERE id = p_document_id AND user_id = p_user_id;
  RETURN QUERY SELECT p_document_id;
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_document_delete(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finalize_document_delete(uuid, uuid, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_document_delete(uuid, uuid, text) TO service_role;


-- 8. Claim stale upload operations for safe crash recovery.
--    Upload RPC commit and cleanup claim serialize on the same operation row.
CREATE OR REPLACE FUNCTION public.claim_stale_upload_operations(
  p_stale_before timestamptz,
  p_limit integer DEFAULT 25
)
RETURNS TABLE (id uuid, storage_path text, user_id uuid)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  UPDATE public.upload_operations u
  SET document_id = d.id, status = 'committed', updated_at = now()
  FROM public.documents d
  WHERE u.storage_path = d.storage_path
    AND u.user_id = d.user_id
    AND u.status IN ('pending', 'processing', 'cleaning');

  RETURN QUERY
  WITH candidates AS (
    SELECT u.id
    FROM public.upload_operations u
    WHERE u.status IN ('pending', 'processing', 'cleaning')
      AND u.updated_at < p_stale_before
      AND NOT EXISTS (
        SELECT 1 FROM public.documents d WHERE d.storage_path = u.storage_path
      )
    ORDER BY u.updated_at ASC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.upload_operations u
    SET status = 'cleaning', updated_at = now()
    FROM candidates c
    WHERE u.id = c.id
    RETURNING u.id, u.storage_path, u.user_id
  )
  SELECT claimed.id, claimed.storage_path, claimed.user_id FROM claimed;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_stale_upload_operations(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_stale_upload_operations(timestamptz, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_stale_upload_operations(timestamptz, integer) TO service_role;

-- 9. Claim unresolved orphan-file records. Failed claims can retry after the
--    claim timestamp ages; concurrent workers skip rows locked by another run.
CREATE OR REPLACE FUNCTION public.claim_storage_orphan_outbox(
  p_stale_before timestamptz,
  p_limit integer DEFAULT 25
)
RETURNS TABLE (id uuid, storage_path text, document_id uuid, user_id uuid)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  -- Resolve, but never delete, any outbox item whose path is currently live.
  UPDATE public.storage_orphan_outbox o
  SET resolved_at = now(),
      resolution_note = 'retained: storage path is still referenced by a document'
  WHERE o.resolved_at IS NULL
    AND EXISTS (
      SELECT 1 FROM public.documents d
      WHERE d.storage_path = o.storage_path
        AND (o.user_id IS NULL OR d.user_id = o.user_id)
    );

  RETURN QUERY
  WITH candidates AS (
    SELECT o.id
    FROM public.storage_orphan_outbox o
    WHERE o.resolved_at IS NULL
      AND (o.claimed_at IS NULL OR o.claimed_at < p_stale_before)
      AND NOT EXISTS (
        SELECT 1 FROM public.documents d
        WHERE d.storage_path = o.storage_path
          AND (o.user_id IS NULL OR d.user_id = o.user_id)
      )
    ORDER BY o.created_at ASC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.storage_orphan_outbox o
    SET claimed_at = now()
    FROM candidates c
    WHERE o.id = c.id
    RETURNING o.id, o.storage_path, o.document_id, o.user_id
  )
  SELECT claimed.id, claimed.storage_path, claimed.document_id, claimed.user_id FROM claimed;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_storage_orphan_outbox(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_storage_orphan_outbox(timestamptz, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_storage_orphan_outbox(timestamptz, integer) TO service_role;

COMMIT;

-- ============================================================================
-- Cleanup runbook (read-only queries; run manually with MD approval).
-- These are NOT part of the migration; they are the operational follow-ups.
--
-- A. Orphan outbox: pending old-file deletions (Edge Function crashed or
--    the storage removal failed). Retry each one, then mark it resolved.
--    SELECT id, storage_path, document_id, reason, created_at
--    FROM public.storage_orphan_outbox WHERE resolved_at IS NULL
--    ORDER BY created_at;
--    -- After successfully removing the storage object:
--    UPDATE public.storage_orphan_outbox
--    SET resolved_at = now(), resolution_note = 'removed by cleanup'
--    WHERE id = '<outbox-id>';
--
-- B. Temp upload operations stuck in 'pending' (Edge Function crashed).
--    For each row, check whether the file is referenced by a documents row:
--      - referenced  -> the RPC committed; mark the operation 'committed'.
--      - not referenced -> delete the storage object, mark 'cleaned'.
--    SELECT id, storage_path, document_id, user_id, created_at
--    FROM public.upload_operations
--    WHERE status IN ('pending', 'processing', 'cleaning')
--      AND updated_at < now() - interval '15 minutes'
--    ORDER BY created_at;
--
-- C. Stale delete claims (claim succeeded but finalize never ran, e.g. the
--    Edge Function crashed after the storage removal). The file is already
--    gone, so finalize the row (delete it) — or retry the delete flow.
--    SELECT id, user_id, file_name, storage_path, delete_claimed_at
--    FROM public.documents
--    WHERE delete_claimed_at IS NOT NULL
--      AND delete_claimed_at < now() - interval '1 hour';
--
-- D. Stuck 'processing' rows (from the OLD code path only; the RPC design
--    never writes a 'processing' row). Listed for completeness.
--    SELECT id, user_id, file_name, storage_path, status, updated_at
--    FROM public.documents
--    WHERE status = 'processing' AND updated_at < now() - interval '1 hour';
--
-- E. Orphan storage scan (backup detection; a file is an orphan ONLY when
--    no documents row references it — never by path prefix alone).
--    Compare storage.objects (bucket 'user-documents') against
--    public.documents.storage_path and delete unreferenced objects only
--    after confirming they are not a live temp upload in progress.
-- ============================================================================
