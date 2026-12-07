// documents.ts — pure, testable helpers for the process-document Edge Function.
//
// This module has NO Deno-specific APIs and NO Supabase imports, so it can be
// unit-tested with Node's built-in test runner (`node --test`) as well as used
// by the Deno Edge Function (`supabase/functions/process-document/index.ts`).
//
// It holds:
//   - the shared limits (5 MB, 100 pages, 1000-char chunks),
//   - file validation + chunking + filename helpers (moved from index.ts),
//   - the server-side SHA-256 helper (client fileHash is NEVER trusted),
//   - the temp-storage-path builder (staging location for re-process),
//   - the chunk-entry builder + strict chunk validation (mirrors the RPC checks),
//   - the PostgreSQL unique-violation / constraint-name helpers (23505 handling).
//
// The Edge Function (index.ts) imports these. The tests
// (documents.test.ts) import these. Neither the function nor the tests
// should duplicate this logic.

export const MAX_FILE_SIZE = 5 * 1024 * 1024;
export const MAX_PDF_PAGES = 100;
export const CHUNK_SIZE = 1000;
export const CHUNK_OVERLAP = 0;
export const ALLOWED_EXTENSIONS = new Set(["pdf", "txt"]);
export const PDF_MAGIC = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

// --- File type detection -------------------------------------------------------

export function isPdfMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  return bytes[0] === PDF_MAGIC[0] && bytes[1] === PDF_MAGIC[1] &&
    bytes[2] === PDF_MAGIC[2] && bytes[3] === PDF_MAGIC[3];
}

export function isTextFile(bytes: Uint8Array): boolean {
  const checkLen = Math.min(bytes.length, 512);
  let nullCount = 0;
  for (let i = 0; i < checkLen; i++) {
    if (bytes[i] === 0) nullCount++;
  }
  return nullCount < checkLen * 0.1;
}

export function sanitizeFileName(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[.-]+/, "")
    .slice(0, 100);
}

// --- Base64 / text --------------------------------------------------------------

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function decodeText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

// --- Chunking -------------------------------------------------------------------

export function chunkText(text: string, size: number): string[] {
  if (text.length <= size) return [text];

  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = start + size;
    if (end >= text.length) {
      chunks.push(text.slice(start).trim());
      break;
    }
    const searchStart = start + Math.floor(size * 0.8);
    const slice = text.slice(searchStart, end);
    const lastNewline = slice.lastIndexOf("\n");
    const lastSentence = Math.max(
      slice.lastIndexOf("।"),
      slice.lastIndexOf(". "),
      slice.lastIndexOf("! "),
      slice.lastIndexOf("? "),
    );
    const breakOffset = Math.max(lastNewline, lastSentence);
    if (breakOffset >= 0) {
      end = searchStart + breakOffset + 1;
    }
    const chunk = text.slice(start, end).trim();
    if (chunk.length > 0) chunks.push(chunk);
    if (end <= start) {
      start = start + 1;
    } else {
      start = end;
    }
  }
  return chunks.filter((c) => c.length > 0);
}

// --- Server-side SHA-256 --------------------------------------------------------
// The client-supplied fileHash is NEVER trusted. The Edge Function always
// computes the hash from the file bytes and uses that value for storage and
// dedup. The client hash is only logged when it differs (observability).

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const hashBuf = await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource);
  return [...new Uint8Array(hashBuf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function isValidSha256Hex(value: string | null | undefined): boolean {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

// --- Temp storage path ----------------------------------------------------------
// Staging location for a new upload / re-process. The documents row is NOT
// updated to this path until the RPC commits, so the file is "temporary"
// (unreferenced) until then. After a successful re-process the row points at
// this path (it becomes the live file); the old file is deleted only after
// the RPC commits. No file is ever MOVED. A file is an orphan ONLY when no
// documents row references it — never by path prefix alone.

export function tempStoragePath(userId: string, fileName: string): string {
  return `${userId}/tmp/${crypto.randomUUID()}-${sanitizeFileName(fileName)}`;
}

// --- Chunk entries (for the RPC) -------------------------------------------------

export interface ChunkEntry {
  chunk_index: number;
  total_chunks: number;
  title: string;
  content: string;
  source: string;
  category: string;
}

export function buildChunkEntries(
  chunks: string[],
  title: string,
  fileName: string,
): ChunkEntry[] {
  const totalChunks = chunks.length;
  return chunks.map((chunk, i) => ({
    chunk_index: i,
    total_chunks: totalChunks,
    title: `${title} (part ${i + 1}/${totalChunks})`,
    content: chunk,
    source: `document:${fileName}`,
    category: "document-chunk",
  }));
}

// Strict chunk validation — mirrors the checks the RPC enforces, so the Edge
// Function fails fast (before calling the RPC) on malformed chunk data.
// Returns an error message string, or null when the entries are valid.
export function validateChunkEntries(entries: unknown): string | null {
  if (!Array.isArray(entries) || entries.length === 0) {
    return "chunks must be a non-empty array";
  }
  const total = entries.length;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i] as Record<string, unknown>;
    if (typeof e !== "object" || e === null) {
      return `chunk ${i}: not an object`;
    }
    if (e.chunk_index !== i) {
      return `chunk ${i}: chunk_index must be ${i} (sequential, 0-based)`;
    }
    if (e.total_chunks !== total) {
      return `chunk ${i}: total_chunks must equal ${total}`;
    }
    if (typeof e.title !== "string" || e.title.length === 0) {
      return `chunk ${i}: title must be a non-empty string`;
    }
    if (typeof e.content !== "string" || e.content.length === 0) {
      return `chunk ${i}: content must be a non-empty string`;
    }
    if (typeof e.source !== "string" || e.source.length === 0) {
      return `chunk ${i}: source must be a non-empty string`;
    }
    if (typeof e.category !== "string" || e.category.length === 0) {
      return `chunk ${i}: category must be a non-empty string`;
    }
  }
  return null;
}

// --- PostgreSQL unique-violation (23505) helpers ---------------------------------
// The dedup indexes are:
//   - documents_user_client_upload_idx  (user_id, client_upload_id)  [unique, partial]
//   - documents_user_sha_idx            (user_id, file_sha256, file_name) [unique, partial]
// On a 23505 the error message names the violated index. Checking the NAME
// (not just the code) tells the caller WHICH dedup key to look up.

export type DuplicateConstraint = "client_upload_id" | "file_sha256" | null;

export function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (!e) return false;
  if (e.code === "23505") return true;
  return typeof e.message === "string" && e.message.includes("duplicate key");
}

export function detectDuplicateConstraint(errorMessage: string): DuplicateConstraint {
  if (errorMessage.includes("documents_user_client_upload_idx")) {
    return "client_upload_id";
  }
  if (errorMessage.includes("documents_user_sha_idx")) {
    return "file_sha256";
  }
  return null;
}

// --- Delete finalize error classification ------------------------------------
// A concurrent delete can finalize first (deleting the row). The second
// delete's finalize then raises 'document_not_found_or_forbidden' because
// the row is already gone. That is the desired end state (the document IS
// deleted), so it maps to HTTP 404, not 500. Any other finalize error is a
// real failure (500) — the row remains claimed for the cleanup job.
// (F1 fix, 2026-12-07: the finalize handler previously returned 500 for
// every error, so a concurrent delete could return 500 instead of 404.)
export function isDocumentNotFoundMessage(message: string | null | undefined): boolean {
  return typeof message === "string" && message.includes("document_not_found_or_forbidden");
}
