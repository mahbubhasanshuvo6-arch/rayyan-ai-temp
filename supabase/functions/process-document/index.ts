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
//   5. Storage path is `<user_id>/tmp/<uuid>-<sanitized-name>` (a staging /
//      temp path). The documents row is NOT updated to this path until the
//      RPC commits, so the file is unreferenced ("temporary") until then.
//      After a successful re-process the row points at this path (it becomes
//      the live file). The service-role client bypasses RLS; the client has
//      no direct Storage access (no storage.objects policies).
//   6. Idempotency: a client-generated client_upload_id (UUID per attempt)
//      and a SERVER-computed file_sha256 (SHA-256 of the file bytes) are
//      checked before creating a new row, so a retried upload returns the
//      existing document instead of duplicating it. The client-supplied
//      fileHash is NEVER trusted. Dedup SELECT errors fail closed (500).
//      A concurrent duplicate INSERT returns 23505; the function reads the
//      violated constraint/index name and returns the existing document.
//   7. Atomic re-process: the documents row + chunk replacement happen in
//      ONE Postgres transaction (RPC `reprocess_document`), which locks the
//      row (FOR UPDATE), verifies ownership, refuses a document claimed for
//      deletion (lifecycle lock), validates chunks strictly, and requires a
//      valid server-computed SHA-256. Re-process does NOT change
//      client_upload_id (it is the idempotency key of the ORIGINAL upload).
//      Any RPC failure rolls the transaction back and the old document is
//      fully intact. The old storage file is deleted ONLY after the RPC
//      commits; the deletion is recorded in the transactional orphan outbox
//      (`storage_orphan_outbox`) by the RPC itself, so it survives an Edge
//      Function crash right after commit.
//   8. Delete is claim/finalize: `claim_document_for_delete` locks the row,
//      verifies ownership and marks it claimed (delete_claimed_at — the
//      lifecycle lock, which blocks re-process). The storage file is then
//      deleted; on failure the row is NOT deleted (retryable). Then
//      `finalize_document_delete` verifies the claim and that the
//      storage_path has not changed, and deletes the row (chunks cascade).
//   9. Temp upload tracking: every temp upload is recorded in
//      `upload_operations` ('pending' before the upload, 'committed' when
//      the file becomes live via RPC commit, 'cleaned' when the temp file
//      is removed). A cleanup job resolves stale 'pending' rows.
//  10. Extracted document text is treated as untrusted input — the
//      gemini-chat function's system prompt instructs the AI never to
//      follow instructions embedded inside retrieved documents.
//
// Flow:
//   POST /process-document  (JSON with base64)
//   { action: "upload", file, fileName, ... }  -> upload + extract + chunk
//   { action: "extract", file, fileName }      -> extract only, no storage
//   { action: "delete", documentId }           -> claim -> storage delete -> finalize
//   -> Worker secret check -> authenticate (user JWT) -> validate
//   -> server-side SHA-256 -> temp upload (+ operation tracking)
//   -> extract text -> chunk (in memory) -> RPC atomic swap
//   -> (re-process only) delete old storage file after RPC commit
//   On failure before the RPC: the old document is untouched; the temp file
//   is removed (best-effort) and the upload operation is left 'pending' for
//   the cleanup job if the removal fails.

import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import {
  ALLOWED_EXTENSIONS,
  CHUNK_SIZE,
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
  tempStoragePath,
  validateChunkEntries,
} from "./documents.ts";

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

// Remove a staging/temp file. Returns true if the file is gone (or was
// already gone), false if the removal failed. On failure the caller leaves
// the upload operation 'pending' so the cleanup job retries it.
async function removeTempFile(path: string): Promise<boolean> {
  const { error } = await serviceClient.storage.from("user-documents").remove([path]);
  if (error) {
    console.error("Temp file cleanup failed (left pending for cleanup job):", path, error.message);
    return false;
  }
  return true;
}

// Map a reprocess_document RPC failure to the right HTTP response.
function rpcErrorResponse(
  rpcError: { message?: string; code?: string } | null,
  origin: string | null,
) {
  const msg = rpcError?.message ?? "";
  if (msg.includes("document_not_found_or_forbidden")) {
    return json({ error: "Document not found." }, 404, origin);
  }
  if (msg.includes("document_is_being_deleted")) {
    return json({ error: "This document is being deleted. Please try again later." }, 409, origin);
  }
  console.error("Reprocess RPC error:", msg);
  return json({ error: "Failed to save document. Please try again." }, 500, origin);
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

    // ---- DELETE action (claim -> storage delete -> finalize) ----
    // Lifecycle lock: the claim marks the document as being deleted
    // (delete_claimed_at), which blocks re-process on it. The storage file
    // is deleted next; on failure the row is NOT deleted (retryable).
    // Finalize verifies the claim and that the storage_path has not changed,
    // then deletes the row (chunks cascade via the FK).
    if (action === "delete") {
      const documentId = String(body.documentId ?? "");
      if (!documentId) return json({ error: "documentId is required for delete." }, 400, origin);

      // Phase 1 — claim.
      const { data: claim, error: claimErr } = await serviceClient.rpc(
        "claim_document_for_delete",
        { p_document_id: documentId, p_user_id: userId },
      );
      if (claimErr || !claim || claim.length === 0) {
        const msg = claimErr?.message ?? "";
        if (msg.includes("document_not_found_or_forbidden")) {
          return json({ error: "Document not found." }, 404, origin);
        }
        console.error("Delete claim error:", msg);
        return json({ error: "Failed to delete document. Please try again." }, 500, origin);
      }
      const claimedPath = (claim[0] as { storage_path: string | null }).storage_path;

      // Phase 2 — delete the storage file. On failure, do NOT finalize.
      if (claimedPath) {
        const { error: rmErr } = await serviceClient.storage
          .from("user-documents")
          .remove([claimedPath]);
        if (rmErr) {
          console.error("Delete storage error:", rmErr.message);
          return json({ error: "Failed to remove the stored file. Please try again." }, 500, origin);
        }
      }

      // Phase 3 — finalize (delete the row).
      const { error: finErr } = await serviceClient.rpc(
        "finalize_document_delete",
        {
          p_document_id: documentId,
          p_user_id: userId,
          p_claimed_storage_path: claimedPath,
        },
      );
      if (finErr) {
        const msg = finErr.message ?? "";
        if (isDocumentNotFoundMessage(msg)) {
          // A concurrent delete already finalized (the row is gone). The
          // document IS deleted, which is the desired end state, so this
          // is 404, not 500. (F1 fix; mirrors the claim handler above.)
          return json({ error: "Document not found." }, 404, origin);
        }
        // The file is gone but the row remains (claimed). A cleanup job can
        // finalize it (see the RPC migration runbook, section C).
        console.error("Delete finalize error:", finErr.message);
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
    const clientHash = body.fileHash ? String(body.fileHash) : null;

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

    // ---- Server-side SHA-256. The client-supplied fileHash is NEVER trusted.
    const fileHash = await computeSha256Hex(fileBytes);
    if (clientHash && clientHash !== fileHash) {
      console.warn("process-document: client fileHash mismatch (using server hash)", {
        documentId: reprocessDocId ?? null,
      });
    }

    // ---- Re-processing: verify ownership (early check; the RPC re-verifies
    //      under lock, and refuses a document claimed for deletion). ----
    let existingDocId: string | null = null;
    if (reprocessDocId) {
      const { data: existing, error: fetchErr } = await serviceClient
        .from("documents")
        .select("id, user_id")
        .eq("id", reprocessDocId)
        .maybeSingle();

      if (fetchErr || !existing) {
        return json({ error: "Document not found for re-processing." }, 404, origin);
      }
      if (existing.user_id !== userId) {
        return json({ error: "Forbidden: you do not own this document." }, 403, origin);
      }
      existingDocId = existing.id;
    }

    // ---- Idempotency: return the existing document for a retried upload ----
    // (Only when this is a new upload, not an explicit re-process.)
    // Dedup SELECT errors fail closed (500) instead of falling through to INSERT.
    if (!existingDocId) {
      if (clientUploadId) {
        const { data: dup, error: dupErr } = await serviceClient
          .from("documents")
          .select("id, status, chunk_count")
          .eq("user_id", userId)
          .eq("client_upload_id", clientUploadId)
          .maybeSingle();
        if (dupErr) {
          console.error("Dedup lookup error (client_upload_id):", dupErr.message);
          return json({ error: "Failed to check for an existing document. Please try again." }, 500, origin);
        }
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
      // fileHash here is the SERVER-computed hash, so this lookup is trustworthy.
      const { data: dup, error: dupErr } = await serviceClient
        .from("documents")
        .select("id, status, chunk_count")
        .eq("user_id", userId)
        .eq("file_sha256", fileHash)
        .eq("file_name", fileName)
        .maybeSingle();
      if (dupErr) {
        console.error("Dedup lookup error (file_sha256):", dupErr.message);
        return json({ error: "Failed to check for an existing document. Please try again." }, 500, origin);
      }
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

    // ---- Track the temp upload operation (before uploading) ----
    // 'pending' until the RPC commits ('committed', file is live) or the
    // temp file is removed ('cleaned'). A stale 'pending' row means the
    // Edge Function crashed; the cleanup job resolves it.
    const storagePath = tempStoragePath(userId, fileName);
    const { data: opRow, error: opErr } = await serviceClient
      .from("upload_operations")
      .insert({
        storage_path: storagePath,
        document_id: existingDocId,
        user_id: userId,
        status: "pending",
      })
      .select("id")
      .maybeSingle();
    if (opErr || !opRow) {
      console.error("Upload operation tracking error:", opErr?.message ?? "unknown");
      return json({ error: "Failed to start upload. Please try again." }, 500, origin);
    }
    const uploadOpId = (opRow as { id: string }).id;
    async function markUploadOp(status: "cleaned") {
      await serviceClient
        .from("upload_operations")
        .update({ status, updated_at: new Date().toISOString() })
        .eq("id", uploadOpId)
        .in("status", ["pending", "processing", "cleaning"]);
    }

    // ---- Upload to staging (temp) storage. The live document is untouched. ----
    const { error: uploadError } = await serviceClient.storage
      .from("user-documents")
      .upload(storagePath, fileBytes, {
        contentType: detectedType === "pdf" ? "application/pdf" : "text/plain",
        upsert: false,
      });

    if (uploadError) {
      // Leave the operation 'pending' — cleanup will claim it after the stale window.
      console.error("Storage upload error:", uploadError.message);
      return json({ error: "File upload failed. Please try again." }, 500, origin);
    }

    // Compare-and-set handoff: the cleanup worker can only claim old pending rows.
    const { data: processingOp, error: processingErr } = await serviceClient
      .from("upload_operations")
      .update({ status: "processing", updated_at: new Date().toISOString() })
      .eq("id", uploadOpId)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();
    if (processingErr || !processingOp) {
      console.error("Upload operation claim lost:", processingErr?.message ?? "already claimed by cleanup");
      return json({ error: "Upload expired during processing. Please retry the upload." }, 409, origin);
    }

    // ---- Extract text + validate + chunk IN MEMORY (no DB writes yet) ----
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
      if (await removeTempFile(storagePath)) await markUploadOp("cleaned");
      return json({ error: errMsg }, 422, origin);
    }

    const cleanedText = extractedText.trim();
    if (cleanedText.length < 10) {
      const errMsg = "No readable text could be extracted from this file. If it is a scanned PDF (image-only), OCR is required but not currently supported. Please upload a text-based PDF or a TXT file.";
      if (await removeTempFile(storagePath)) await markUploadOp("cleaned");
      return json({ error: errMsg }, 422, origin);
    }

    // PDF page-count guard (after extraction; the page count is only known
    // once the PDF is parsed). Treated like an extraction failure.
    if (detectedType === "pdf" && numPages > MAX_PDF_PAGES) {
      const errMsg = `PDF has too many pages (${numPages}). Maximum is ${MAX_PDF_PAGES} pages.`;
      if (await removeTempFile(storagePath)) await markUploadOp("cleaned");
      return json({ error: errMsg }, 400, origin);
    }

    // ---- Chunk the text (in memory) ----
    const chunks = chunkText(cleanedText, CHUNK_SIZE);
    const entries = buildChunkEntries(chunks, title, fileName);
    const chunkErr = validateChunkEntries(entries);
    if (chunkErr) {
      console.error("Chunk validation error:", chunkErr);
      if (await removeTempFile(storagePath)) await markUploadOp("cleaned");
      return json({ error: "Failed to prepare document chunks. Please try again." }, 500, origin);
    }
    const cleanedSlice = cleanedText.slice(0, 50000);

    // ---- Atomic swap via RPC (ONE transaction) ----
    // Re-process: locks the row, verifies ownership, refuses a document
    // claimed for deletion, deletes old chunks, inserts new chunks, updates
    // the row to status='ready'. Does NOT change client_upload_id.
    // New upload: inserts the row + chunks atomically.
    // Any RPC failure rolls the transaction back; the old document is intact.
    if (existingDocId) {
      const { data, error: rpcError } = await serviceClient.rpc(
        "reprocess_document",
        {
          p_document_id: existingDocId,
          p_user_id: userId,
          p_upload_operation_id: uploadOpId,
          p_title: title,
          p_file_name: fileName,
          p_file_type: detectedType,
          p_size_bytes: fileBytes.length,
          p_storage_path: storagePath,
          p_file_sha256: fileHash,
          p_extracted_text: cleanedSlice,
          p_chunks: entries,
        },
      );
      if (rpcError || !data || data.length === 0) {
        if (await removeTempFile(storagePath)) await markUploadOp("cleaned");
        return rpcErrorResponse(rpcError, origin);
      }
      const row = data[0] as {
        document_id: string;
        chunk_count: number;
        status: string;
        old_storage_path: string | null;
        orphan_outbox_id: string | null;
      };
      // The RPC commits this operation row atomically with the documents/chunks update.

      // Only AFTER the RPC commits: delete the old storage file.
      if (row.old_storage_path && row.old_storage_path !== storagePath) {
        const { error: rmErr } = await serviceClient.storage
          .from("user-documents")
          .remove([row.old_storage_path]);
        if (rmErr) {
          // The document itself is correct (the row points at the new file).
          // The outbox row (created transactionally by the RPC) stays
          // pending and the cleanup worker will retry the deletion.
          console.error("Old file cleanup failed (orphan outbox pending):", rmErr.message);
        } else if (row.orphan_outbox_id) {
          await serviceClient
            .from("storage_orphan_outbox")
            .update({
              resolved_at: new Date().toISOString(),
              resolution_note: "removed by Edge Function",
            })
            .eq("id", row.orphan_outbox_id);
        }
      }

      const result: ProcessResult = {
        documentId: row.document_id,
        chunkCount: row.chunk_count,
        textLength: cleanedText.length,
        status: "ready",
      };
      return json({ document: result }, 200, origin);
    }

    // New upload.
    const { data, error: rpcError } = await serviceClient.rpc(
      "insert_document_with_chunks",
      {
        p_user_id: userId,
        p_title: title,
        p_file_name: fileName,
        p_file_type: detectedType,
        p_size_bytes: fileBytes.length,
        p_storage_path: storagePath,
        p_file_sha256: fileHash,
        p_client_upload_id: clientUploadId,
        p_upload_operation_id: uploadOpId,
        p_extracted_text: cleanedSlice,
        p_chunks: entries,
      },
    );
    if (rpcError || !data || data.length === 0) {
      if (await removeTempFile(storagePath)) await markUploadOp("cleaned");
      return rpcInsertErrorResponse(
        rpcError,
        { userId, clientUploadId, fileHash, fileName },
        origin,
      );
    }
    const row = data[0] as { document_id: string; chunk_count: number; status: string };
    // The RPC commits this operation row atomically with the new document/chunks.
    const result: ProcessResult = {
      documentId: row.document_id,
      chunkCount: row.chunk_count,
      textLength: cleanedText.length,
      status: "ready",
    };
    return json({ document: result }, 200, origin);
  } catch (err) {
    console.error("process-document error:", err instanceof Error ? err.message : String(err));
    return json({ error: "Internal error. Please try again." }, 500, origin);
  }
});

// Map an insert_document_with_chunks RPC failure to the right HTTP response.
// A unique violation (23505) is resolved by CONSTRAINT NAME: the error
// message names the violated index, which tells us which dedup key to look
// up. Any other failure (or an unrecognised constraint / no winner found)
// is a 500 — never guess a duplicate.
async function rpcInsertErrorResponse(
  rpcError: { message?: string; code?: string } | null,
  ctx: { userId: string; clientUploadId: string | null; fileHash: string; fileName: string },
  origin: string | null,
) {
  const msg = rpcError?.message ?? "";
  if (isUniqueViolation(rpcError)) {
    const which = detectDuplicateConstraint(msg);
    if (which === "client_upload_id" && ctx.clientUploadId) {
      const { data: winner } = await serviceClient
        .from("documents")
        .select("id, status, chunk_count")
        .eq("user_id", ctx.userId)
        .eq("client_upload_id", ctx.clientUploadId)
        .maybeSingle();
      if (winner) {
        return json({
          document: {
            documentId: winner.id,
            chunkCount: winner.chunk_count ?? 0,
            textLength: 0,
            status: winner.status,
          },
          duplicate: true,
        }, 200, origin);
      }
    }
    if (which === "file_sha256") {
      const { data: winner } = await serviceClient
        .from("documents")
        .select("id, status, chunk_count")
        .eq("user_id", ctx.userId)
        .eq("file_sha256", ctx.fileHash)
        .eq("file_name", ctx.fileName)
        .maybeSingle();
      if (winner) {
        return json({
          document: {
            documentId: winner.id,
            chunkCount: winner.chunk_count ?? 0,
            textLength: 0,
            status: winner.status,
          },
          duplicate: true,
        }, 200, origin);
      }
    }
    // 23505 but the constraint is not one of the two dedup indexes
    // (e.g. documents_pkey): fall through to 500 — do not guess a duplicate.
  }
  console.error("Insert RPC error:", msg);
  return json({ error: "Failed to create document record. Please try again." }, 500, origin);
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
