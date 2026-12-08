# Documents Cleanup Worker — Preview Only

Status: implementation artifact; NOT deployed or scheduled yet.
Target: Supabase project `yykeusyzjmdguimyztkj`, branch `build-test/preview-01`,
Cloudflare Worker `rayyan-ai-worker-preview` only.

## Design

The separate Preview Cloudflare Worker runs a cron event every 15 minutes and
calls `/functions/v1/cleanup-document-operations`. The Supabase function
accepts POST only and validates the existing `WORKER_SHARED_SECRET` header.
The gateway `apikey` header uses the public-safe Supabase publishable key.
The cleanup function uses the Supabase service-role key only server-side.

No browser route is added to the Worker allowlist. No service-role key or
Worker shared secret is stored in source or sent to browser code.

## Recovery state machine

`upload_operations`:
- `pending`: inserted before Storage upload.
- `processing`: Storage upload succeeded; parsing/chunking is underway.
- `committed`: the SQL upload/re-process RPC updates the document/chunks and
  this row in the SAME transaction.
- `cleaning`: a service-role-only claim RPC acquired the row lock and claimed
  an old, unreferenced temporary object for cleanup.
- `cleaned`: the temporary Storage object has been removed.
- `blocked`: path validation failed; no object was removed and the row is
  retained for manual review. This state is intentionally excluded from retries.

The process function changes pending -> processing with a compare-and-set
update. The final RPC only commits an operation still in processing. The
cleanup claim RPC uses `FOR UPDATE SKIP LOCKED`; it cannot win after the
upload RPC has locked/committed the operation row. If cleanup wins, the upload
RPC raises and its document/chunk transaction rolls back.

`storage_orphan_outbox`:
- The re-process RPC creates the old-file outbox row in the same transaction
  as the document path swap.
- The cleanup claim RPC assigns `claimed_at` with `FOR UPDATE SKIP LOCKED`.
- The storage path is checked against `documents.storage_path` again before
  deletion. Referenced objects are retained and the outbox row is resolved
  with an explanatory note.
- Failed removals keep the claim timestamp fresh; another run retries after
  the 15-minute stale window.

Both queues are processed in bounded batches (default 25, max 100), and every
Storage path must be scoped to the row's `user_id`. Unsafe paths are never
deleted.

## Required Preview configuration (not done by this commit)

1. Apply the Corrected Documents Migration SQL.
2. Apply the Documents RPC Migration SQL.
3. Deploy `process-document` and `cleanup-document-operations`; both
   validate the Worker shared secret in code. The cleanup function uses
   `verify_jwt=false` plus the custom shared-secret header.
4. Keep the existing `WORKER_SHARED_SECRET` secret in the Supabase function
   and Preview Worker. The public-safe `SUPABASE_PUBLISHABLE_KEY` is a Worker
   variable in `wrangler.preview.toml`; it is not a frontend build variable.
5. Deploy the separate Preview Worker so the 15-minute cron trigger is active.
   Do NOT deploy the Production Worker.

## Operational checks after approval

- Invoke cleanup manually once with the Worker shared secret, then inspect the
  returned counts and logs.
- Verify outbox rows resolve only after successful removal or when the path is
  still referenced.
- Verify stale upload rows move to cleaned only after successful removal.
- Test a failed Storage removal and confirm the claim is retried after 15 min.
- Live concurrency Tests 1–9 remain separate and must run with test-only
  documents and two test users.
- This worker is not a general orphan bucket scanner. It handles only objects
  recorded by these two tracking tables; full bucket reconciliation is separate.
