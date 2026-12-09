import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const correctedMigration = await readFile(
  new URL("../../documents/documents-migration-sql-audit-corrected.sql", import.meta.url),
  "utf8",
);
const rpcMigration = await readFile(
  new URL("../../documents/documents-rpc-migration.sql", import.meta.url),
  "utf8",
);

test("F9 unique constraint guard is scoped to public.documents", () => {
  assert.match(
    correctedMigration,
    /conname = 'documents_id_user_id_key'[\s\S]*?conrelid = 'public\.documents'::regclass/,
  );
});

test("documents and chunks keep least-privilege table grants", () => {
  assert.match(correctedMigration, /REVOKE ALL ON public\.documents FROM authenticated;/);
  assert.match(correctedMigration, /GRANT SELECT ON public\.documents TO authenticated;/);
  assert.match(correctedMigration, /REVOKE ALL ON public\.documents FROM anon;/);
  assert.match(correctedMigration, /REVOKE ALL ON public\.document_chunks FROM anon, authenticated;/);
  assert.match(correctedMigration, /GRANT SELECT ON public\.document_chunks TO authenticated;/);
  assert.doesNotMatch(correctedMigration, /\bDROP\s+(TABLE|SCHEMA)\b/i);
});

test("all RPC bodies use complete dollar quoting and one transaction", () => {
  assert.equal((rpcMigration.match(/AS \$\$/g) ?? []).length, 6);
  assert.equal((rpcMigration.match(/^\$\$;$/gm) ?? []).length, 6);
  assert.doesNotMatch(rpcMigration, /AS \$(?!\$)\s*BEGIN/);
  assert.doesNotMatch(rpcMigration, /^\$;$/m);
  assert.match(rpcMigration, /^BEGIN;$/m);
  assert.match(rpcMigration, /^COMMIT;$/m);
});

test("all six RPCs revoke client execution and retain service_role execution", () => {
  const signatures = [
    "reprocess_document(uuid, uuid, uuid, text, text, text, bigint, text, text, text, jsonb)",
    "insert_document_with_chunks(uuid, text, text, text, bigint, text, text, uuid, uuid, text, jsonb)",
    "claim_document_for_delete(uuid, uuid)",
    "finalize_document_delete(uuid, uuid, text)",
    "claim_stale_upload_operations(timestamptz, integer)",
    "claim_storage_orphan_outbox(timestamptz, integer)",
  ];
  for (const signature of signatures) {
    assert.ok(
      rpcMigration.includes(`REVOKE ALL ON FUNCTION public.${signature} FROM PUBLIC;`),
      `missing PUBLIC revoke for ${signature}`,
    );
    assert.ok(
      rpcMigration.includes(`REVOKE ALL ON FUNCTION public.${signature} FROM anon, authenticated;`),
      `missing client-role revoke for ${signature}`,
    );
    assert.ok(
      rpcMigration.includes(`GRANT EXECUTE ON FUNCTION public.${signature} TO service_role;`),
      `missing service_role grant for ${signature}`,
    );
  }
});

test("RPC migration has no executable statements after COMMIT", () => {
  const commitAt = rpcMigration.lastIndexOf("\nCOMMIT;");
  assert.ok(commitAt > 0, "COMMIT should exist");
  const tail = rpcMigration.slice(commitAt + "\nCOMMIT;".length);
  assert.ok(
    tail.split("\n").every((line) => !line.trim() || line.trimStart().startsWith("--")),
    "only comments and whitespace may follow COMMIT",
  );
});

test("upload operation stale index covers every reclaimable state", () => {
  assert.match(
    rpcMigration,
    /ON public\.upload_operations \(updated_at\)\s+WHERE status IN \('pending', 'processing', 'cleaning'\)/,
  );
});

test("upload cleanup states and atomic commit guard are present", () => {
  assert.match(rpcMigration, /'pending', 'processing', 'cleaning', 'committed', 'cleaned', 'blocked'/);
  assert.equal(
    (rpcMigration.match(/WHERE id = p_upload_operation_id AND user_id = p_user_id AND status = 'processing';/g) ?? []).length,
    2,
  );
  assert.equal((rpcMigration.match(/FOR UPDATE SKIP LOCKED/g) ?? []).length, 2);
  assert.match(rpcMigration, /claim_stale_upload_operations/);
  assert.match(rpcMigration, /claim_storage_orphan_outbox/);
  assert.match(rpcMigration, /retained: storage path is still referenced by a document/);
  assert.match(rpcMigration, /u\\.user_id = d\\.user_id/);
  assert.match(rpcMigration, /o\\.user_id IS NULL OR d\\.user_id = o\\.user_id/);
});
