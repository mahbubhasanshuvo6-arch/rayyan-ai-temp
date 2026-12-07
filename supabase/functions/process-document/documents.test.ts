// documents.test.ts — unit tests for the pure helpers in documents.ts.
//
// Run with Node's built-in test runner (same pattern as agent-run):
//   node --experimental-strip-types --test supabase/functions/process-document/documents.test.ts
//
// These tests cover ONLY the pure, DB-free logic (chunking, filenames,
// validation, hashing, paths, constraint parsing). They do NOT touch a live
// database, storage, or any Edge Function. The RPC / concurrency /
// two-user-isolation behaviour is covered by the live test plan in
// hidden_files/documents-live-concurrency-tests.md (requires the migrations
// + function deploy, which need separate approval).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ALLOWED_EXTENSIONS,
  MAX_FILE_SIZE,
  MAX_PDF_PAGES,
  base64ToBytes,
  buildChunkEntries,
  chunkText,
  computeSha256Hex,
  decodeText,
  detectDuplicateConstraint,
  isDocumentNotFoundMessage,
  isPdfMagic,
  isTextFile,
  isUniqueViolation,
  isValidSha256Hex,
  sanitizeFileName,
  tempStoragePath,
  validateChunkEntries,
} from "./documents.ts";

// --- Limits ---------------------------------------------------------------------

test("limits are the documented values (5 MB, 100 pages)", () => {
  assert.equal(MAX_FILE_SIZE, 5 * 1024 * 1024);
  assert.equal(MAX_PDF_PAGES, 100);
  assert.ok(ALLOWED_EXTENSIONS.has("pdf"));
  assert.ok(ALLOWED_EXTENSIONS.has("txt"));
  assert.ok(!ALLOWED_EXTENSIONS.has("docx"));
});

// --- Chunking -------------------------------------------------------------------

test("chunkText returns a single chunk for short text", () => {
  assert.deepEqual(chunkText("hello world", 1000), ["hello world"]);
});

test("chunkText splits long text into bounded chunks with no empty chunk", () => {
  const text = "word ".repeat(500); // 2500 chars
  const chunks = chunkText(text, 1000);
  assert.ok(chunks.length >= 3);
  for (const c of chunks) {
    assert.ok(c.length > 0);
    assert.ok(c.length <= 1000);
  }
  // No text is lost: the chunks joined cover the whole input (modulo trimming).
  const joined = chunks.join(" ");
  assert.ok(joined.length >= text.trim().length - chunks.length);
});

test("chunkText prefers a sentence/newline break inside the last 20%", () => {
  const first = "A".repeat(800);
  const rest = "B".repeat(500);
  const text = `${first}\n${rest}`;
  const chunks = chunkText(text, 1000);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks[0].endsWith("A"));
  assert.ok(!chunks[0].includes("B"));
});

test("chunkText handles Bengali text", () => {
  const text = "বাংলাদেশের জাতীয় মাছ ইলিশ। ".repeat(100);
  const chunks = chunkText(text, 1000);
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(c.length > 0 && c.length <= 1000);
});

// --- Filenames ------------------------------------------------------------------

test("sanitizeFileName strips unsafe characters and caps at 100 chars", () => {
  assert.equal(sanitizeFileName("my file (1).pdf"), "my_file_1_.pdf");
  // The existing sanitizer replaces "/" with "_" and strips leading dots;
  // the result is a safe storage-object key (not a filesystem path).
  assert.equal(sanitizeFileName("../../../etc/passwd"), "_.._.._etc_passwd");
  assert.equal(sanitizeFileName(".hidden"), "hidden");
  const long = "a".repeat(150) + ".pdf";
  assert.equal(sanitizeFileName(long).length, 100);
});

// --- File type detection ---------------------------------------------------------

test("isPdfMagic detects the %PDF header", () => {
  assert.equal(isPdfMagic(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])), true);
  assert.equal(isPdfMagic(new Uint8Array([0x25, 0x50, 0x44, 0x45])), false);
  assert.equal(isPdfMagic(new Uint8Array([0x25, 0x50])), false);
});

test("isTextFile rejects binary content and accepts plain text", () => {
  const text = new TextEncoder().encode("hello, this is plain text.\nsecond line.");
  assert.equal(isTextFile(text), true);
  const binary = new Uint8Array(512).fill(0);
  assert.equal(isTextFile(binary), false);
});

// --- Base64 / text ----------------------------------------------------------------

test("base64ToBytes round-trips through Buffer", () => {
  const b64 = Buffer.from("hello world", "utf-8").toString("base64");
  const bytes = base64ToBytes(b64);
  assert.equal(decodeText(bytes), "hello world");
});

test("decodeText decodes UTF-8 including Bengali", () => {
  const bytes = new TextEncoder().encode("আসসালামু আলাইকুম");
  assert.equal(decodeText(bytes), "আসসালামু আলাইকুম");
});

// --- Server-side SHA-256 -----------------------------------------------------------

test("computeSha256Hex matches the known SHA-256 vector for 'hello'", async () => {
  const bytes = new TextEncoder().encode("hello");
  const hash = await computeSha256Hex(bytes);
  assert.equal(hash, "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
});

test("computeSha256Hex is deterministic and returns 64 lowercase hex chars", async () => {
  const bytes = new TextEncoder().encode("rayyan-ai-test");
  const a = await computeSha256Hex(bytes);
  const b = await computeSha256Hex(bytes);
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(isValidSha256Hex(a), true);
});

test("isValidSha256Hex rejects bad values", () => {
  assert.equal(isValidSha256Hex(null), false);
  assert.equal(isValidSha256Hex(undefined), false);
  assert.equal(isValidSha256Hex(""), false);
  assert.equal(isValidSha256Hex("xyz"), false);
  assert.equal(isValidSha256Hex("A".repeat(64)), false); // uppercase is not accepted
  assert.equal(isValidSha256Hex("a".repeat(63)), false);
  assert.equal(isValidSha256Hex("a".repeat(65)), false);
  assert.equal(isValidSha256Hex("a".repeat(64)), true);
});

// --- Temp storage path ---------------------------------------------------------------

test("tempStoragePath is under the user's tmp/ folder and sanitizes the name", () => {
  const userId = "11111111-2222-3333-4444-555555555555";
  const path = tempStoragePath(userId, "my file (1).pdf");
  assert.ok(path.startsWith(`${userId}/tmp/`));
  assert.ok(path.endsWith("my_file_1_.pdf"));
  assert.ok(!path.includes(" "));
  // Two calls give different UUIDs (no collision on the random part).
  const path2 = tempStoragePath(userId, "my file (1).pdf");
  assert.notEqual(path, path2);
});

// --- Chunk entries + strict validation ------------------------------------------------

test("buildChunkEntries + validateChunkEntries accept a well-formed set", () => {
  const entries = buildChunkEntries(["first chunk", "second chunk"], "Doc", "doc.txt");
  assert.equal(entries.length, 2);
  assert.equal(entries[0].chunk_index, 0);
  assert.equal(entries[1].chunk_index, 1);
  assert.equal(entries[0].total_chunks, 2);
  assert.equal(entries[1].total_chunks, 2);
  assert.equal(entries[0].title, "Doc (part 1/2)");
  assert.equal(entries[0].source, "document:doc.txt");
  assert.equal(entries[0].category, "document-chunk");
  assert.equal(validateChunkEntries(entries), null);
});

test("validateChunkEntries rejects an empty array", () => {
  assert.equal(validateChunkEntries([]), "chunks must be a non-empty array");
  assert.equal(validateChunkEntries(null), "chunks must be a non-empty array");
});

test("validateChunkEntries rejects a gap or duplicate chunk_index", () => {
  const entries = buildChunkEntries(["a", "b"], "Doc", "doc.txt");
  // Gap: second entry claims index 2 while total_chunks is 2 (valid range 0..1).
  const gapped = [entries[0], { ...entries[1], chunk_index: 2 }];
  assert.match(validateChunkEntries(gapped) ?? "", /chunk_index/);
  // Duplicate: the same entry twice (second position expects index 1).
  const dup = [entries[0], entries[0]];
  assert.match(validateChunkEntries(dup) ?? "", /chunk_index/);
});

test("validateChunkEntries rejects a wrong total_chunks", () => {
  const entries = buildChunkEntries(["a", "b"], "Doc", "doc.txt");
  const wrong = entries.map((e) => ({ ...e, total_chunks: 5 }));
  assert.match(validateChunkEntries(wrong) ?? "", /total_chunks/);
});

test("validateChunkEntries rejects empty content", () => {
  const entries = buildChunkEntries(["a", "b"], "Doc", "doc.txt");
  const bad = [{ ...entries[0], content: "" }, entries[1]];
  assert.match(validateChunkEntries(bad) ?? "", /content/);
});

// --- Unique-violation (23505) helpers ---------------------------------------------------

test("isUniqueViolation detects code 23505 and 'duplicate key' messages", () => {
  assert.equal(isUniqueViolation({ code: "23505", message: "x" }), true);
  assert.equal(isUniqueViolation({ message: 'duplicate key value violates unique constraint "foo"' }), true);
  assert.equal(isUniqueViolation({ code: "23503", message: "foreign key" }), false);
  assert.equal(isUniqueViolation(null), false);
});

test("detectDuplicateConstraint reads the violated index name", () => {
  assert.equal(
    detectDuplicateConstraint('duplicate key value violates unique constraint "documents_user_client_upload_idx"'),
    "client_upload_id",
  );
  assert.equal(
    detectDuplicateConstraint('duplicate key value violates unique constraint "documents_user_sha_idx"'),
    "file_sha256",
  );
  assert.equal(
    detectDuplicateConstraint('duplicate key value violates unique constraint "documents_pkey"'),
    null,
  );
  assert.equal(detectDuplicateConstraint("some other error"), null);
});

// --- Delete finalize error classification (F1 regression) ------------------------
// A concurrent delete can finalize first, so the second delete's finalize
// raises 'document_not_found_or_forbidden' (the row is already gone). The
// Edge Function maps that to HTTP 404, not 500 — the document IS deleted,
// which is the desired end state. Any other finalize error stays 500.
// These tests cover the classifier the finalize handler uses; the live
// concurrent-delete race itself is covered by Test 2 in
// hidden_files/documents-live-concurrency-tests.md (needs live deploy).

test("isDocumentNotFoundMessage detects the finalize not_found error (F1)", () => {
  // The exact message the finalize RPC raises when the row is already gone.
  assert.equal(isDocumentNotFoundMessage("document_not_found_or_forbidden"), true);
  // A wrapped/prefixed message (e.g. from PostgREST) still matches.
  assert.equal(
    isDocumentNotFoundMessage('P0001: document_not_found_or_forbidden'),
    true,
  );
});

test("isDocumentNotFoundMessage rejects other finalize errors (stay 500)", () => {
  assert.equal(isDocumentNotFoundMessage("document_not_claimed_for_delete"), false);
  assert.equal(isDocumentNotFoundMessage("document_changed_since_claim"), false);
  assert.equal(isDocumentNotFoundMessage("some other database error"), false);
  assert.equal(isDocumentNotFoundMessage(""), false);
  assert.equal(isDocumentNotFoundMessage(null), false);
  assert.equal(isDocumentNotFoundMessage(undefined), false);
});
