# Documents Live Concurrency Tests — Plan + Scripts (NOT RUN)

## Status: NOT RUN
These tests require a LIVE Preview Supabase project with:
  (1) the Corrected Migration SQL applied,
  (2) the RPC Migration SQL applied,
  (3) the rewritten process-document function deployed (verify_jwt=true),
  (4) the Preview Worker redeployed (with WORKER_SHARED_SECRET set),
  (5) two test user accounts (User A and User B) with valid JWTs.
None of (1)–(4) has been done — MD forbade migration apply, secret setup,
function deploy and Worker deploy in the implementation handoff. So these
tests are NOT RUN. This file is the executable plan + scripts for when MD
approves each step separately. Do NOT run these against Production or the
old project. Use test files only (never a real user document).

## Prerequisites (each needs its own approval)
- P0. Corrected Migration SQL applied to yykeusyzjmdguimyztkj.
- P1. RPC Migration SQL applied to yykeusyzjmdguimyztkj.
- P2. process-document and cleanup-document-operations deployed. Both validate
  the Worker shared secret in code; cleanup has verify_jwt=false.
- P3. Preview Worker redeployed with cron trigger. WORKER_SHARED_SECRET must
  exist as a Cloudflare Worker secret AND a Supabase Edge Function secret.
- P4. Two test accounts with JWTs (access tokens). Call them TOKEN_A and
  TOKEN_B. Never put a real password or token in this file.

## Common setup (all tests)
- Worker base URL: https://rayyan-ai-worker-preview.mahbubhasanshuvo6.workers.dev
- Function URL: ${WORKER}/functions/v1/process-document
- Headers for every call:
    Authorization: Bearer <TOKEN>
    apikey: <Preview publishable key>
    Content-Type: application/json
    X-Rayyan-Session: 1
- Test file: a small TXT file (e.g. 2000 chars of lorem text) base64-encoded.
  Record its server-side SHA-256 (compute with `sha256sum` or the function's
  stored file_sha256 after a successful upload).
- Helper: after each test, verify state with read-only SQL (via mgmt.py or
  the Dashboard SQL Editor):
    SELECT id, user_id, file_name, storage_path, status, chunk_count,
           file_sha256, client_upload_id, delete_claimed_at, updated_at
    FROM public.documents WHERE id = '<doc-id>';
    SELECT count(*) FROM public.document_chunks WHERE document_id = '<doc-id>';
    SELECT storage_path, reason, resolved_at FROM public.storage_orphan_outbox
    WHERE document_id = '<doc-id>';
    SELECT storage_path, status FROM public.upload_operations
    WHERE document_id = '<doc-id>' ORDER BY created_at DESC LIMIT 5;

## Test 1 — Concurrent Re-process (same document, two files at once)
Goal: two simultaneous re-processes on the same document serialize
(FOR UPDATE lock); the final state matches exactly ONE of the two uploads;
no duplicate/mixed chunks; no data loss.
Steps:
  1. User A uploads file F1 (TXT) -> document D (status ready, chunk_count C1).
     Record D's row + chunk hashes + storage file SHA-256.
  2. Fire TWO re-process requests for D at the same time (e.g. with `&` in
     bash or a small parallel script): one with file F2, one with file F3
     (different content). Both use action:"upload", documentId:D.
  3. Both should return 200 (serialized, last-writer-wins). Neither may
     return 500 for a locking/serialization reason. (If one returns 409
     "being deleted", the test setup is wrong — no delete is running.)
  4. Verify (SQL):
     - D's row: storage_path, file_sha256, chunk_count, status='ready'
       match EXACTLY ONE of F2/F3 (not a mix).
     - document_chunks count == D.chunk_count, and every chunk's
       (chunk_index, total_chunks, content) matches the winning file's
       chunks only (no chunk from the losing file).
     - The losing file's temp storage object is gone (or in the orphan
       outbox as resolved) — not referenced by D.
     - The old (F1) file is gone (or in the orphan outbox as resolved).
  5. PASS iff the final state is exactly one consistent version.

## Test 2 — Concurrent Delete (same document, two deletes at once)
Goal: two simultaneous deletes on the same document do not error badly
and do not leave the document half-deleted.
Steps:
  1. User A uploads file F1 -> document D.
  2. Fire TWO delete requests for D at the same time (action:"delete",
     documentId:D).
  3. Expected: one returns 200 (success). The other returns EITHER 200
     (idempotent claim returns the same claim, finalize already done — but
     note: after the first finalize the row is gone, so the second claim
     raises not_found -> 404) OR 404 (document already deleted). Both are
     acceptable; a 500 is NOT acceptable.
  4. Verify (SQL): D's row is gone; document_chunks count for D is 0;
     the storage file is gone.
  5. PASS iff the document + chunks + file are all gone and no 500 occurred.

## Test 3 — Delete vs Re-process (race)
Goal: a Delete and a Re-process racing on the same document cannot
corrupt it. Whichever wins, the document ends in a consistent state.
Steps:
  1. User A uploads file F1 -> document D. Record D's row + chunks + file hash.
  2. Fire a delete request AND a re-process request (with file F2) for D
     at the same time.
  3. Possible outcomes. In this design the delete always wins eventually
     (it claims whatever the current version is), so when BOTH requests
     complete normally the PRIMARY expected outcome is: D deleted.
     - Delete claims first -> re-process refused (409) -> D deleted.
     - Re-process commits first -> delete claims the NEW version,
       deletes the NEW file F2, and finalizes -> D deleted.
     The re-process may return 200 (if it committed before the delete
     claimed) or 409 (if the delete claimed first). The delete returns 200.
     The KEY invariant: D is either fully deleted (row+chunks+file gone)
     or fully present with F2's content (row+chunks+file consistent). It
     must NEVER be half-deleted (e.g. row present but file gone, or
     chunks from F1 mixed with F2).
  4. Verify (SQL): PRIMARY expectation is (row gone AND chunks 0 AND file
     gone). The alternative (row present with F2's
     storage_path/file_sha256/chunk_count AND chunks match F2 AND file
     present) is acceptable ONLY if the delete itself failed (e.g. its
     storage removal returned 500, so the row stays claimed for retry) —
     in that case record the delete failure separately. No mixed state
     in either case.
  5. PASS iff the final state is one of the two consistent states above
     (primary: row gone).

## Test 4 — Re-process failure preserves the old document (the critical proof)
Goal: force the re-process RPC to fail mid-transaction and prove the old
document is byte-identical afterwards.
Steps:
  1. User A uploads file F1 -> document D (status ready). Record:
     - the full row (all columns) via SELECT,
     - chunk count + SHA-256 of the concatenated chunk contents,
     - the storage file's SHA-256 (download via the service-role client
       or list + fetch the object).
  2. Force an RPC failure. Options (pick one that is safe and repeatable):
     (a) Send a re-process with a chunk payload that violates the RPC's
         strict validation — e.g. a file whose extracted text is valid
         but, via a test-only request, pass a malformed chunk array.
         (This needs a direct RPC call, not the Edge Function — see the
         SQL below. It tests the RPC's atomicity directly.)
     (b) Temporarily make the chunk insert fail (e.g. by inserting a
         conflicting row into document_chunks that violates the
         UNIQUE(document_id, chunk_index) — then re-process; the RPC's
         DELETE removes it first, so this does NOT fail. Do NOT use this.)
     (c) The most reliable: call the RPC directly with a valid document
         but an INVALID chunk array (e.g. chunk_index 5 with
         total_chunks 2), and confirm it raises an exception.
  3. Direct RPC call (via the service-role client / Dashboard SQL Editor
     as the service role, or via PostgREST with the service-role key):
       SELECT * FROM public.reprocess_document(
         '<doc-id>', '<user-a-id>', 'T', 'f.txt', 'txt', 10,
         '<user-a-id>/tmp/xxx-f.txt',
         'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
         'hello world', '[{"chunk_index": 5, "total_chunks": 2, "title": "x", "content": "y", "source": "s", "category": "c"}]'::jsonb);
     Expected: an exception (chunk_index validation). The transaction rolls back.
  4. Verify (SQL + storage): D's row is byte-identical to step 1 (every
     column, including storage_path, file_sha256, chunk_count, status,
     client_upload_id, delete_claimed_at IS NULL); chunk count + content
     hash identical; storage file SHA-256 identical. The temp file from
     the failed attempt is gone (or in the orphan outbox / upload_operations
     as pending->cleaned).
  5. PASS iff all four (row, chunks, file, no stray temp file) are identical.

## Test 5 — Two-user isolation (re-process + delete + RPC direct)
Goal: User B cannot re-process, delete, or RPC-touch User A's document.
Steps:
  1. User A uploads file F1 -> document D.
  2. User B sends a re-process for D (B's JWT, A's documentId) -> expect 403.
  3. User B sends a delete for D (B's JWT) -> expect 404 (claim raises
     not_found for B) — NOT 200, and D must still exist afterwards.
  4. User B calls the RPCs directly via PostgREST with B's JWT:
       POST /rest/v1/rpc/reprocess_document (B's JWT) -> expect permission
       denied (EXECUTE is service_role only) or 404/403. It must NOT
       succeed. Same for claim_document_for_delete / finalize_document_delete.
  5. User B's direct SELECT on document_chunks for D returns 0 rows (RLS).
  6. Verify: D's row, chunks and file are unchanged.
  7. PASS iff all of the above hold.

## Test 6 — Wrong client hash is ignored (server-side SHA-256)
Steps:
  1. User A uploads file F1 with a deliberately WRONG fileHash in the
     request body (e.g. 64 zeroes).
  2. Expect 200. Verify the stored file_sha256 equals the TRUE SHA-256
     of F1's bytes (compute locally), NOT the wrong value sent.
  3. Upload the same file F1 again (new clientUploadId, correct hash) ->
     expect duplicate:true (the server hash matches, so dedup works).
  4. PASS iff the stored hash is the server-computed value and dedup works.

## Test 7 — Delete with storage-removal failure (retryable)
Steps:
  1. User A uploads file F1 -> document D.
  2. Make the storage removal fail. (In practice: this is hard to force
     without breaking the bucket. A practical approach is to delete the
     storage object manually first via the Dashboard, then call delete —
     the Edge Function's remove() on a missing object returns success
     (no-op), so this does NOT simulate a failure. A true failure
     simulation needs a network/permission fault. If it cannot be forced
     safely, record this test as NOT RUN with the reason, and rely on the
     code review of the error check + the claim/finalize design.)
  3. If a failure can be forced: expect 500, and D's row must still exist
     with delete_claimed_at set (claimed, retryable). Retry the delete ->
     expect 200 and D gone.
  4. PASS iff the first attempt returns 500 without deleting the row and
     the retry succeeds.

## Test 8 — 5 MB and 100-page limits (use generated test files only)
Steps:
  1. 5 MB TXT upload -> 200. Over-5 MB file -> 400.
  2. ~50-page PDF -> 200. ~100-page PDF -> 200 (boundary). 101+ page PDF
     -> 400.
  3. Record HTTP status, duration, and whether any 546 occurs. If a
     5 MB / 100-page case returns 546, the limits must be lowered and the
     test re-run (do not raise the limit without a passing test + MD approval).
  4. PASS iff the limits behave as specified and no stuck 'processing'
     row remains (the RPC design never writes one).

## Test 9 — Orphan outbox + temp upload tracking (crash recovery)
Goal: prove that an Edge Function crash after RPC commit does not lose
the old-file deletion, and a crash after temp upload does not lose the
temp file.
Steps:
  1. Re-process D with file F2 (happy path). Verify: the old file is gone
     AND the orphan outbox row for it is marked resolved (resolved_at set).
  2. Simulate a crash: this is hard to force on a managed Edge Function.
     The practical verification is: (a) confirm the outbox row is created
     by the RPC in the same transaction (verify by calling the RPC
     directly and checking the outbox row exists immediately after commit,
     before any Edge Function cleanup runs); (b) confirm a stale
     'pending' upload_operations row (older than 15 min, file not
     referenced) is picked up by the cleanup query in the RPC migration
     runbook (section B) and its file is removed.
  3. PASS iff (a) and (b) hold. A true crash-injection test is NOT RUN
     (cannot be forced safely on the managed platform); record it as such.

## Test 10 — Cleanup worker safety + retry recovery
Goal: prove scheduled cleanup only removes stale, unreferenced temp objects
and outbox objects, and can retry after a transient Storage removal failure.
Steps:
  1. Create one fresh upload_operations row in 'processing' with a live test
     upload; invoke cleanup immediately. It must remain untouched because it
     is younger than 15 minutes.
  2. Complete a new-upload RPC and verify its upload_operations row becomes
     'committed' in the same transaction as documents + document_chunks.
  3. Create a test-only stale 'pending' upload operation older than 15 minutes
     for an unreferenced user-scoped temp path and a corresponding temporary
     Storage object. Run cleanup; expect status 'cleaned' and object removed.
  4. Create a stale outbox row for an unreferenced test object. Run cleanup;
     expect the object removed and resolved_at set. Also create an outbox row
     whose path is still referenced by a documents row; expect the object
     retained and the row resolved with a 'retained' note.
  5. Force one controlled Storage removal failure. Verify the row remains in
     retryable 'cleaning' / unresolved state, then succeeds after the next
     stale window. Do not simulate failures by changing global bucket policy.
  6. Run two cleanup invocations concurrently. Verify FOR UPDATE SKIP LOCKED
     prevents duplicate claims and no object still referenced by a document
     is removed.
  7. PASS only if all state transitions and object checks match; otherwise
     report exact rows and mark NOT RUN for any unsafe-to-force failure case.

## Reporting
For each test, record: the test name, the steps run, the HTTP status codes,
the SQL verification queries + their results (row counts, hashes), and
PASS / FAIL / NOT RUN with the reason. Never call a test PASS without
running it. The live tests above are NOT RUN until MD approves
P0–P4 and they are executed against the Preview project.
