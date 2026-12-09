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


## Final audit addendum (2026-12-09 10:52 Bangladesh time / 04:52 UTC)

### Latest live Preview snapshot
- Supabase project `yykeusyzjmdguimyztkj`: `ACTIVE_HEALTHY`.
- Documents: 10 total; all 10 are `ready`.
- Document chunks: 5,507.
- Upload operations: 15 `committed`, 6 `cleaned`; 0 `pending`, 0 `processing`, 0 `cleaning`.
- Storage orphan outbox: 5 total, 0 unresolved.
- Test operation `a461b9e9-03d5-4095-aaf1-e5d1429bca9f`: status `cleaned`. The corresponding test path had no Storage object (Storage API/RLS prevented creation), so the removal call was a no-op; this does not prove deletion of a real object.
- Referenced document D4 remains `ready`, with 3 chunks and chunk_count 3, as reported by the test operator.

### 10:45 Bangladesh-time Cron — direct log verification
- Direct log evidence at 04:45:05 UTC (Cleanup Function Version 2): HTTP 200.
- Function summary: `processed: 1`, `cleanedUploads: 1`, `cleanedOrphans: 0`, `deferred: 0`, `errors: 0`.
- This confirms the stale test operation was claimed and cleaned by the scheduled run. No manual DB or Storage mutation was performed.

### Live access-control checks
- Bucket `user-documents`: private; 5,242,880-byte limit; allowed MIME types `application/pdf` and `text/plain`.
- No client-facing Storage object policies were found in the inspected policy set; Edge Functions use server-side service-role access.
- `documents`: RLS enabled; authenticated has SELECT only; service_role has server-side CRUD. Owner policy constrains rows by `auth.uid() = user_id`.
- `document_chunks`: RLS enabled; authenticated has SELECT only under owner policy; service_role has server-side CRUD.
- `upload_operations` and `storage_orphan_outbox`: no anon/authenticated table grants found; service_role only.
- Six relevant RPCs were present: `claim_document_for_delete`, `claim_stale_upload_operations`, `claim_storage_orphan_outbox`, `finalize_document_delete`, `insert_document_with_chunks`, and `reprocess_document`. Their EXECUTE grants were limited to `postgres` and `service_role`; no PUBLIC, anon, or authenticated EXECUTE grant was present. The three inspected document write/reprocess/claim RPCs were SECURITY INVOKER with `search_path=public`.

### Current Supabase Advisor findings
- Critical findings: 0; security, performance, and health checks completed.
- Warnings remain: leaked-password protection disabled (Auth setting); 22 RLS init-plan performance warnings across the project (including the Documents policies); and one multiple-permissive-policy performance warning on `system_settings`.
- These are recorded as warnings, not silently marked fixed. The project-wide policy optimization and Auth setting change are outside this Documents-only validation and were not changed.

### Final status
**Preview Documents Core validation: PASS.** The 10:45 cleanup run is now directly log-verified. All document rows are `ready`; no pending/processing/cleaning upload operations and no unresolved outbox entries were found.

**Fault-injection validation remains PARTIAL.** Test 7 and Test 10 Storage-failure/concurrent-cleanup substeps remain NOT RUN for the safety and credential-access reasons recorded above. This report is not Production approval. Main, Production, and the old Supabase project were not touched.


## Next-module handoff snapshot (2026-12-09)

The Documents Core is complete for Preview validation. A follow-on read-only check identified the Agent module as the next highest-priority unfinished area.

### Live Agent snapshot
- Preview `agent-run` Edge Function: ACTIVE, deployed Version 3, `verify_jwt=false` (the handler must therefore validate the bearer JWT itself).
- Agent tables exist: `agent_tasks`, `agent_steps`, `agent_events`, `agent_approvals`, `agent_memory`, `agent_quota_limits`, `agent_tool_calls`, and `agent_archive`.
- RPCs exist: `agent_commit_memory`, `agent_consume_quota`, `agent_decide_approval`, and `check_quota`. The three agent RPCs inspected have `search_path=public`; they are SECURITY DEFINER, so their bodies, caller identity checks, and EXECUTE grants require focused review before further rollout.
- Current persisted task counts: 17 tasks; 6 completed, 10 failed, 1 queued. There are 31 steps, 1 approval, 66 events, 1 memory row, and 0 tool-call rows.
- Failed-task error grouping: 7 failures report `That address is not a public web page.`; 3 report `Could not create a plan: The plan was not valid JSON.`. These counts are historical persisted rows; they are not proof that the current deployed version still reproduces either failure.
- Frontend Agent client files exist: `src/lib/agent.ts` and `src/lib/useAgent.ts`; backend implementation is `supabase/functions/agent-run/index.ts`.
- The current Agent implementation includes web_search, read_url and calculate tools, per-run limits, retries, timeouts, approval support, and quota RPC calls. This needs an independent security and end-to-end audit; do not infer full autonomous readiness from table/function existence.

### Next safe work order for Muse
1. Read-only compare Preview branch Agent source, deployed Version 3 behavior, DB schema, RPC bodies/grants, and frontend request/response contracts.
2. Reproduce the three invalid-plan JSON failures in a test-only account; add robust bounded JSON extraction/validation and tests without weakening schema validation.
3. Investigate the seven URL validation failures using benign public test URLs; preserve DNS/IP SSRF protections and do not whitelist private/reserved addresses.
4. Review `read_url` for DNS rebinding/redirect/IPv6 edge cases; do not weaken public-address checks. Add tests for loopback, private, link-local, IPv4-mapped IPv6, redirects, and public host resolution.
5. Verify the handler's own JWT validation because deployed `verify_jwt=false`; confirm user identity comes only from verified JWT, never request body.
6. Review SECURITY DEFINER RPC bodies and grants, quota atomicity, approval ownership/state transitions, task ownership, and concurrency/lease behavior.
7. Run Preview-only tests with dedicated test accounts, then Typecheck/Build. Only after evidence and explicit user approval consider a Preview-only code commit/deploy. Never touch Main, Production, old project, secrets, or paid services.

### Broader remaining project priorities (previously agreed)
After Agent: Chat security/reliability (adult-link prevention F2; rate-limit/retry/fallback F1; factuality F3), then thread titles/continuation/streaming UI; then complete Researcher/Verifier, Memory/Reporter, and Builder workflows. Keep every stage Preview-only and distinguish Build PASS from Live Feature PASS.
