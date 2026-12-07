// process-document: receives a document upload (PDF/TXT), validates it,
// extracts text, splits into chunks, and stores them in document_chunks.
// Also supports a "delete" action to remove a document, its chunks and storage.
// Also supports a stateless "extract" action (chat PDF attachments) that
// returns extracted text without storing anything.
//
// Canonical tables: documents (metadata) + document_chunks (chunks).
// Security:
//   1. Worker-only: the request must carry X-Rayyan-Worker-Auth matching the
//      WORKER_SHARED_SECRET (or WORKER_SHARED_SECRET_PREVIOUS during rotation)
//      set as a Supabase Edge Function secret. The secret is injected by the
//      Cloudflare Worker; it never appears in the frontend or repository.
//      If the secret is not configured, the function fails closed (500).
//   2. Mandatory authenticated JWT: the Bearer token must be a valid user
//      JWT, verified with serviceClient.auth.getUser(). Anonymous access and
//      owner_label are NOT supported. A missing/invalid/non-user token is 401.
//      (verify_jwt=true is also set at deploy time so the gateway rejects
//      invalid JWTs before invoking the function.)
//   3. Ownership: every document row is scoped to user_id. Delete and
//      re-process verify documents.user_id === the authenticated user (403
//      otherwise). document_chunks has a composite FK
//      (document_id, user_id) -> documents(id, user_id) so a chunk can only
//      reference a document owned by the same user.
//   4. File validation: type check (PDF/TXT only), size limit (5 MB),
//      magic byte check for PDFs, binary detection for TXT, PDF page-count
//      guard (max 100 pages). The detected type comes from the file bytes,
//      never from the client-supplied fileType.
//   5. Storage path is `<user_id>/<uuid>-<sanitized-name>` where user_id is
//      the authenticated user UUID. The service-role client bypasses RLS;
//      the client has no direct Storage access (no storage.objects policies).
//   6. Idempotency: a client-generated client_upload_id (UUID per attempt)
//      and a file_sha256 (SHA-256 of the file bytes) are checked before
//      creating a new row, so a retried upload returns the existing document
//      instead of duplicating it.
//   7. Failure cleanup: if chunk insertion fails, the uploaded storage file
//      is removed and any partially inserted chunks are deleted. If deleting
//      old chunks during re-processing fails, the request fails (500) instead
//      of continuing with stale chunks.
//   8. Extracted document text is treated as untrusted input — the
//      gemini-chat function's system prompt instructs the AI never to
//      follow instructions embedded inside retrieved documents.
//
// Flow:
//   POST /process-document  (JSON with base64)
//   { action: "upload", file, fileName, ... }  -> upload + extract + chunk
//   { action: "extract", file, fileName }      -> extract only, no storage
//   { action: "delete", documentId }           -> delete document + chunks + storage
//   -> Worker secret check -> authenticate (user JWT) -> validate
//   -> upload to private storage -> create documents row (status=processing)
//   -> extract text -> chunk -> insert document_chunks
//   -> update documents status to 'ready'
//   On failure: set status='failed', remove the storage file and partial
//   chunks where applicable.

import { createClient } from "npm:@supabase/supabase-js@2.57.4";

// --- CORS --------------------------------------------------------------------
// Restricted to the real browser origins. The Worker handles the browser
// preflight for Worker-proxied calls; this list is the second layer for
// direct calls. The Capacitor origins below are ASSUMED (they match the
// Worker's EXTRA_ALLOWED_ORIGINS) — the real APK Origin must be measured
// from Worker logs and this list corrected if it differs.
const ALLOWED_ORIGINS = new Set([
  "https://mahbubhasanshuvo6-arch.github.io",
  "http://localhost:5173",
  "https://localhost",
  "capacitor://localhost",
]);

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const WORKER_SHARED_SECRET = Deno.env.get("WORKER_SHARED_SECRET") ?? "";
const WORKER_SHARED_SECRET_PREVIOUS =
  Deno.env.get("WORKER_SHARED_SECRET_PREVIOUS") ?? "";

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_PDF_PAGES = 100;
const CHUNK_SIZE = 1000;
const CHUNK_OVERLAP = 0;
const ALLOWED_EXTENSIONS = new Set(["pdf", "txt"]);
const PDF_MAGIC = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

// --- CORS helper ---------------------------------------------------------------
function corsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-Client-Info, Apikey, X-Rayyan-Worker-Auth",
  };
  if (origin !== null && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function json(obj: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json" },
  });
}

// Service-role client for DB + storage operations (bypasses RLS).
const serviceClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

interface ProcessResult {
  documentId: string;
  chunkCount: number;
  textLength: number;
  status: "ready" | "failed";
  error?: string;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders(origin) });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405, origin);
  }

  try {
    // 1. Worker-only enforcement — fail closed if the secret is not configured.
    if (!WORKER_SHARED_SECRET) {
      console.error("process-document: WORKER_SHARED_SECRET is not configured");
      return json({ error: "Service misconfigured." }, 500, origin);
    }
    const workerAuth = req.headers.get("X-Rayyan-Worker-Auth") ?? "";
    const workerOk =
      workerAuth === WORKER_SHARED_SECRET ||
      (WORKER_SHARED_SECRET_PREVIOUS !== "" &&
        workerAuth === WORKER_SHARED_SECRET_PREVIOUS);
    if (!workerOk) {
      return json({ error: "Forbidden." }, 403, origin);
    }

    // 2. Mandatory authenticated JWT — no anonymous, no owner_label.
    const authHeader = req.headers.get("Authorization") ?? "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!token) {
      return json({ error: "Authentication required." }, 401, origin);
    }
    const { data: { user }, error: authErr } = await serviceClient.auth.getUser(token);
    if (authErr || !user) {
      return json({ error: "আপনার সেশন শেষ হয়ে গেছে। দয়া করে আবার লগইন করুন।" }, 401, origin);
    }
    const userId = user.id;

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid JSON body." }, 400, origin);
    }
    const action = String(body.action ?? "upload");

    // ---- EXTRACT action (chat PDF attachments — no DB/storage) ----
    if (action === "extract") {
      const base64 = String(body.file ?? "");
      const fileName = String(body.fileName ?? "file");
      if (!base64) return json({ error: "No file data provided." }, 400, origin);

      const fileBytes = base64ToBytes(base64);
      if (fileBytes.length === 0) return json({ error: "Empty file." }, 400, origin);
      if (fileBytes.length > MAX_FILE_SIZE) {
        return json({ error: "File too large. Maximum size is 5 MB." }, 400, origin);
      }

      const ext = fileName.toLowerCase().split(".").pop() ?? "";
      let detectedType: "pdf" | "txt";
      if (ext === "pdf" || isPdfMagic(fileBytes)) {
        if (!isPdfMagic(fileBytes)) {
          return json({ error: "Invalid PDF file: file signature does not match. The file may be corrupted or is not a real PDF." }, 400, origin);
        }
        detectedType = "pdf";
      } else {
        if (!isTextFile(fileBytes)) return json({ error: "File appears to be binary." }, 400, origin);
        detectedType = "txt";
      }

      let extractedText: string;
      let numPages = 0;
      try {
        if (detectedType === "pdf") {
          const pdf = await extractPdfText(fileBytes);
          extractedText = pdf.text;
          numPages = pdf.numpages;
          if (numPages > MAX_PDF_PAGES) {
            return json({ error: `PDF has too many pages (${numPages}). Maximum is ${MAX_PDF_PAGES} pages.` }, 400, origin);
          }
        } else {
          extractedText = decodeText(fileBytes);
        }
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : "Extraction failed." }, 422, origin);
      }

      const cleaned = extractedText.trim();
      if (cleaned.length < 10) {
        return json({ error: "No readable text could be extracted. If this is a scanned PDF, OCR is not supported." }, 422, origin);
      }
      return json({ text: cleaned.slice(0, 50000), fileName, fileType: detectedType }, 200, origin);
    }

    // ---- DELETE action ----
    if (action === "delete") {
      const documentId = String(body.documentId ?? "");
      if (!documentId) return json({ error: "documentId is required for delete." }, 400, origin);

      const { data: doc, error: fetchErr } = await serviceClient
        .from("documents")
        .select("id, user_id, storage_path")
        .eq("id", documentId)
        .maybeSingle();

      if (fetchErr || !doc) {
        return json({ error: "Document not found." }, 404, origin);
      }
      if (doc.user_id !== userId) {
        return json({ error: "Forbidden: you do not own this document." }, 403, origin);
      }

      if (doc.storage_path) {
        await serviceClient.storage.from("user-documents").remove([doc.storage_path]);
      }
      // Delete the DB row (cascades to document_chunks via the FK).
      const { error: delErr } = await serviceClient
        .from("documents")
        .delete()
        .eq("id", documentId);

      if (delErr) {
        console.error("Delete document error:", delErr.message);
        return json({ error: "Failed to delete document. Please try again." }, 500, origin);
      }
      return json({ success: true }, 200, origin);
    }

    // ---- UPLOAD action (default) ----
    const base64 = String(body.file ?? "");
    const fileName = String(body.fileName ?? "document");
    const title = String(body.title ?? fileName).trim();
    const reprocessDocId = body.documentId ? String(body.documentId) : null;
    const clientUploadId = body.clientUploadId ? String(body.clientUploadId) : null;
    const fileHash = body.fileHash ? String(body.fileHash) : null;

    if (!base64) return json({ error: "No file data provided." }, 400, origin);

    const fileBytes = base64ToBytes(base64);
    if (fileBytes.length === 0) {
      return json({ error: "Empty file." }, 400, origin);
    }
    if (fileBytes.length > MAX_FILE_SIZE) {
      return json({ error: "File too large. Maximum size is 5 MB." }, 400, origin);
    }

    const ext = fileName.toLowerCase().split(".").pop() ?? "";
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return json({ error: `Unsupported file type: .${ext}. Only PDF and TXT files are accepted.` }, 400, origin);
    }

    let detectedType: "pdf" | "txt";
    if (ext === "pdf" || isPdfMagic(fileBytes)) {
      if (!isPdfMagic(fileBytes)) {
        return json({ error: "Invalid PDF file: file signature does not match. The file may be corrupted or is not a real PDF." }, 400, origin);
      }
      detectedType = "pdf";
    } else {
      if (!isTextFile(fileBytes)) {
        return json({ error: "File appears to be binary, not a valid text file." }, 400, origin);
      }
      detectedType = "txt";
    }

    // ---- Re-processing: verify ownership ----
    let existingDocId: string | null = null;
    let existingStoragePath: string | null = null;

    if (reprocessDocId) {
      const { data: existing, error: fetchErr } = await serviceClient
        .from("documents")
        .select("id, user_id, storage_path")
        .eq("id", reprocessDocId)
        .maybeSingle();

      if (fetchErr || !existing) {
        return json({ error: "Document not found for re-processing." }, 404, origin);
      }
      if (existing.user_id !== userId) {
        return json({ error: "Forbidden: you do not own this document." }, 403, origin);
      }
      existingDocId = existing.id;
      existingStoragePath = existing.storage_path;
    }

    // ---- Idempotency: return the existing document for a retried upload ----
    // (Only when this is a new upload, not an explicit re-process.)
    if (!existingDocId) {
      if (clientUploadId) {
        const { data: dup } = await serviceClient
          .from("documents")
          .select("id, status, chunk_count")
          .eq("user_id", userId)
          .eq("client_upload_id", clientUploadId)
          .maybeSingle();
        if (dup) {
          return json({
            document: {
              documentId: dup.id,
              chunkCount: dup.chunk_count ?? 0,
              textLength: 0,
              status: dup.status,
            },
            duplicate: true,
          }, 200, origin);
        }
      }
      if (fileHash) {
        const { data: dup } = await serviceClient
          .from("documents")
          .select("id, status, chunk_count")
          .eq("user_id", userId)
          .eq("file_sha256", fileHash)
          .eq("file_name", fileName)
          .maybeSingle();
        if (dup) {
          return json({
            document: {
              documentId: dup.id,
              chunkCount: dup.chunk_count ?? 0,
              textLength: 0,
              status: dup.status,
            },
            duplicate: true,
          }, 200, origin);
        }
      }
    }

    // ---- Create or reuse the documents record ----
    let documentId: string;
    const storagePath = `${userId}/${crypto.randomUUID()}-${sanitizeFileName(fileName)}`;

    if (existingDocId) {
      const { error: updateErr } = await serviceClient
        .from("documents")
        .update({
          title,
          file_name: fileName,
          file_type: detectedType,
          size_bytes: fileBytes.length,
          storage_path: storagePath,
          status: "processing",
          error_message: null,
          ...(clientUploadId ? { client_upload_id: clientUploadId } : {}),
          ...(fileHash ? { file_sha256: fileHash } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq("id", existingDocId);

      if (updateErr) {
        console.error("Update document error:", updateErr.message);
        return json({ error: "Failed to update document record. Please try again." }, 500, origin);
      }
      documentId = existingDocId;
    } else {
      const { data: docRecord, error: docError } = await serviceClient
        .from("documents")
        .insert({
          user_id: userId,
          title,
          file_name: fileName,
          file_type: detectedType,
          size_bytes: fileBytes.length,
          storage_path: storagePath,
          status: "processing",
          client_upload_id: clientUploadId,
          file_sha256: fileHash,
        })
        .select()
        .maybeSingle();

      if (docError || !docRecord) {
        console.error("Create document error:", docError?.message ?? "unknown");
        return json({ error: "Failed to create document record. Please try again." }, 500, origin);
      }
      documentId = docRecord.id;
    }

    // ---- Upload to storage (service role bypasses RLS) ----
    const { error: uploadError } = await serviceClient.storage
      .from("user-documents")
      .upload(storagePath, fileBytes, {
        contentType: detectedType === "pdf" ? "application/pdf" : "text/plain",
        upsert: false,
      });

    if (uploadError) {
      await serviceClient.from("documents").update({
        status: "failed",
        error_message: "Storage upload failed",
      }).eq("id", documentId);
      console.error("Storage upload error:", uploadError.message);
      return json({ error: "File upload failed. Please try again." }, 500, origin);
    }

    // ---- Extract text ----
    let extractedText: string;
    let numPages = 0;
    try {
      if (detectedType === "pdf") {
        const pdf = await extractPdfText(fileBytes);
        extractedText = pdf.text;
        numPages = pdf.numpages;
      } else {
        extractedText = decodeText(fileBytes);
      }
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : "Unknown extraction error";
      await serviceClient.from("documents").update({
        status: "failed",
        error_message: errMsg,
      }).eq("id", documentId);
      await serviceClient.storage.from("user-documents").remove([storagePath]);
      return json({ error: errMsg }, 422, origin);
    }

    const cleanedText = extractedText.trim();
    if (cleanedText.length < 10) {
      const errMsg = "No readable text could be extracted from this file. If it is a scanned PDF (image-only), OCR is required but not currently supported. Please upload a text-based PDF or a TXT file.";
      await serviceClient.from("documents").update({
        status: "failed",
        error_message: errMsg,
        extracted_text: cleanedText.length > 0 ? cleanedText : null,
      }).eq("id", documentId);
      await serviceClient.storage.from("user-documents").remove([storagePath]);
      return json({ error: errMsg }, 422, origin);
    }

    // PDF page-count guard (after extraction; the page count is only known
    // once the PDF is parsed). Treated like an extraction failure.
    if (detectedType === "pdf" && numPages > MAX_PDF_PAGES) {
      const errMsg = `PDF has too many pages (${numPages}). Maximum is ${MAX_PDF_PAGES} pages.`;
      await serviceClient.from("documents").update({
        status: "failed",
        error_message: errMsg,
      }).eq("id", documentId);
      await serviceClient.storage.from("user-documents").remove([storagePath]);
      return json({ error: errMsg }, 400, origin);
    }

    // ---- Chunk the text ----
    const chunks = chunkText(cleanedText, CHUNK_SIZE);
    const totalChunks = chunks.length;

    // ---- Replace old chunks if re-processing ----
    // A failure here is a hard error (500): continuing would leave old and
    // new chunks mixed and chunk_count wrong.
    if (existingDocId) {
      const { error: delErr } = await serviceClient
        .from("document_chunks")
        .delete()
        .eq("document_id", documentId);

      if (delErr) {
        await serviceClient.from("documents").update({
          status: "failed",
          error_message: "Failed to remove old document chunks",
        }).eq("id", documentId);
        await serviceClient.storage.from("user-documents").remove([storagePath]);
        console.error("Delete old chunks error:", delErr.message);
        return json({ error: "Failed to re-process document. Please try again." }, 500, origin);
      }
      if (existingStoragePath && existingStoragePath !== storagePath) {
        await serviceClient.storage.from("user-documents").remove([existingStoragePath]);
      }
    }

    // ---- Insert chunks into document_chunks ----
    const entries = chunks.map((chunk, i) => ({
      document_id: documentId,
      user_id: userId,
      chunk_index: i,
      total_chunks: totalChunks,
      title: `${title} (part ${i + 1}/${totalChunks})`,
      content: chunk,
      source: `document:${fileName}`,
      category: "document-chunk",
    }));

    const { error: chunkError } = await serviceClient
      .from("document_chunks")
      .insert(entries);

    if (chunkError) {
      // Cleanup: remove the uploaded storage file and any partially
      // inserted chunks, then mark the document failed.
      await serviceClient.storage.from("user-documents").remove([storagePath]);
      await serviceClient.from("document_chunks").delete().eq("document_id", documentId);
      await serviceClient.from("documents").update({
        status: "failed",
        error_message: "Failed to store document chunks",
      }).eq("id", documentId);
      console.error("Chunk storage error:", chunkError.message);
      return json({ error: "Failed to store document chunks. Please try again." }, 500, origin);
    }

    // ---- Update document status ----
    await serviceClient.from("documents").update({
      status: "ready",
      extracted_text: cleanedText.slice(0, 50000),
      chunk_count: totalChunks,
      updated_at: new Date().toISOString(),
    }).eq("id", documentId);

    const result: ProcessResult = {
      documentId,
      chunkCount: totalChunks,
      textLength: cleanedText.length,
      status: "ready",
    };
    return json({ document: result }, 200, origin);
  } catch (err) {
    console.error("process-document error:", err instanceof Error ? err.message : String(err));
    return json({ error: "Internal error. Please try again." }, 500, origin);
  }
});

// ---- Base64 decode -------------------------------------------------------------
function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// ---- PDF text extraction -------------------------------------------------------
async function extractPdfText(bytes: Uint8Array): Promise<{ text: string; numpages: number }> {
  try {
    const { Buffer } = await import("node:buffer");
    const pdfParse = (await import("npm:pdf-parse@1.1.1")).default;
    const buffer = Buffer.from(bytes);
    const data = await pdfParse(buffer);
    return { text: data.text ?? "", numpages: data.numpages ?? 0 };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("ocr") || msg.includes("image") || msg.includes("scan") || msg.includes("empty")) {
      throw new Error("This appears to be a scanned PDF with no extractable text. OCR is not currently supported. Please upload a text-based PDF or a TXT file.");
    }
    throw new Error(`PDF text extraction failed: ${msg}. The file may be corrupted, encrypted, or a scanned image.`);
  }
}

// ---- Text decoding --------------------------------------------------------------
function decodeText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

// ---- Chunking --------------------------------------------------------------------
function chunkText(text: string, size: number): string[] {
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

// ---- File type detection helpers -------------------------------------------------
function isPdfMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  return bytes[0] === PDF_MAGIC[0] && bytes[1] === PDF_MAGIC[1] &&
    bytes[2] === PDF_MAGIC[2] && bytes[3] === PDF_MAGIC[3];
}

function isTextFile(bytes: Uint8Array): boolean {
  const checkLen = Math.min(bytes.length, 512);
  let nullCount = 0;
  for (let i = 0; i < checkLen; i++) {
    if (bytes[i] === 0) nullCount++;
  }
  return nullCount < checkLen * 0.1;
}

function sanitizeFileName(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[.-]+/, "")
    .slice(0, 100);
}
