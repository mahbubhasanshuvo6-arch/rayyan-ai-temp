# Rayyan AI Documents — Live Preview Verification Report
Date: 2026-12-09
Project: `yykeusyzjmdguimyztkj`
Repository: `mahbubhasanshuvo6-arch/rayyan-ai-temp`
Branch: `build-test/preview-01`
Environment: Preview only

## Final result

**Core Documents Flow: PASS.** Tests 1–6 and 8 passed. Test 9's operational outbox/cleanup checks passed, but crash injection was not run. Test 10's core cleanup safety checks passed, but forced Storage-failure retry and concurrent cleanup were not run. Test 7 was not run because safely inducing Storage removal failure on the managed platform was not possible.

This report is a Preview verification record. It is **not** approval to deploy to Production and does not claim every fault-injection scenario passed.

## Results

| Test | Result | Evidence / notes |
|---|---|---|
| 1. Concurrent re-process | PASS | Two concurrent re-process calls returned HTTP 200. Final document matched F3 only (3 chunks, ready); F2 and old F1 were resolved through the orphan outbox. No mixed chunks. |
| 2. Concurrent delete | PASS | Concurrent deletes returned HTTP 200 and HTTP 404; no 500. Document row and chunks were both absent afterward. |
| 3. Delete vs re-process | PASS | Delete returned HTTP 200; re-process returned HTTP 404 after delete completed. Document row and chunks absent; no half-deleted state. |
| 4. Failed re-process atomicity | PASS | Invalid chunk payload raised PostgreSQL P0001: `total_chunks must equal the number of chunks`. Existing document row and chunk hash remained byte-identical. |
| 5. Two-user isolation | PASS | Attacker account F received 403 on re-process, 404 on delete, and 403 on direct RPC attempts. Direct chunk SELECT returned 0 rows through RLS. Owner document remained unchanged. |
| 6. Server-computed file hash | PASS | Upload with an incorrect client hash returned HTTP 200; stored SHA-256 matched the actual file bytes. Re-upload returned `duplicate:true` for the same document. |
| 7. Delete with Storage-removal failure | NOT RUN | A controlled failure could not be induced safely without disrupting the bucket. No global bucket policy change or unsafe fault injection was attempted. |
| 8. File size and PDF page limits | PASS | 5 MB TXT: HTTP 200 (~9.5 s, 5,378 chunks). Over-5 MB: HTTP 400. 50-page and 100-page PDFs: HTTP 200. 101-page PDF: HTTP 400. No 546 timeout and no stuck processing row. |
| 9. Orphan outbox and temp-upload recovery | PASS (partial scope) | Re-process old-file outbox entry resolved. A stale pending upload operation was cleaned by the 10:30 Cron run. Managed-platform crash injection was NOT RUN. |
| 10. Cleanup safety and retry recovery | PASS (partial scope) | Fresh processing operation remained untouched; stale pending operation cleaned; unreferenced outbox object removed/resolved; referenced object retained with a `still referenced by a document` note. Storage-failure retry and concurrent cleanup invocation were NOT RUN because they could not be safely executed with the available test setup. |

## Cron and direct Preview checks

- Cloudflare Preview Worker schedule in `wrangler.preview.toml`: `*/15 * * * *`.
- Supabase cleanup Edge Function: Version 2, ACTIVE, `verify_jwt=false`; function enforces its own worker-shared-secret authorization.
- Cron requests at 09:45 and 10:00 Bangladesh time returned HTTP 200. Logs showed `processed: 0`, `errors: 0` for both runs.
- The 10:30 Bangladesh-time run processed stale test rows as recorded by the test operator.
- Independent read-only database check after the run: 2 documents, both `ready`; 4 chunks; 3 upload operations `committed`, 2 `cleaned`; no stuck processing operation. One test report query also confirmed there were no documents outside `ready`.
- Cleanup URL returning 404 through the public Worker route is by design; the scheduled event calls the Supabase function directly.

## Scope and safety

- All live tests used test-only accounts E (owner) and F (attacker) and test files.
- No Main branch, Production Worker, Production project, or old Supabase project `dckptkibasswiqupmano` was changed.
- No Production deployment is authorized by this report.
- The three unexecuted fault/recovery scenarios remain explicitly open: Test 7, Test 9 crash injection, and Test 10 Storage-failure retry/concurrent cleanup.

## Final assessment

**Preview Core Documents validation: PASS.**

**Complete fault-injection validation: PARTIAL — NOT ALL SCENARIOS RUN.**

Do not label the feature as fully fault-recovery-verified or Production-ready until the outstanding safe test scenarios are addressed or formally accepted as residual limitations.


## Post-report live recheck (2026-12-09 04:37 UTC)

A later read-only recheck found a newer test-state snapshot than the earlier post-Cron snapshot above:
- Documents: 10 total; 0 with status other than `ready`.
- Document chunks: 5,507 (includes the large 5 MB TXT boundary test).
- Unresolved orphan outbox rows: 0.
- Pending upload operations: 0.
- One test-only `processing` operation remains: ID `a461b9e9-03d5-4095-aaf1-e5d1429bca9f`, path under test owner `7f8f859c-7689-4a21-96a8-ddb50d320784/tmp/t10-fresh-op.txt`, created/updated at 04:21:38 UTC. At the recheck it was 16m 15s old.
- The latest observed cleanup Version 2 request was HTTP 200 at 04:30:09 UTC. This occurred before the operation crossed the 15-minute stale threshold, so it does not prove that this specific operation was cleaned.
- The deployed cleanup claim RPC explicitly selects stale `pending`, `processing`, or `cleaning` operations older than the supplied cutoff, while excluding paths still referenced by a document. The next */15 cron tick after the recheck is expected at 04:45 UTC. Its result must be checked before calling this final test operation cleaned.

No database row was modified by this recheck. Do not manually delete or force-clean this row without verifying its test storage object and confirming the next scheduled cleanup result.
