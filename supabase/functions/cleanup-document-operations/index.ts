import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import {
  normalizeBatchSize,
  isSafeUserStoragePath,
  staleBeforeIso,
  workerSecretMatches,
} from "./cleanup.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const WORKER_SHARED_SECRET = Deno.env.get("WORKER_SHARED_SECRET") ?? "";
const WORKER_SHARED_SECRET_PREVIOUS = Deno.env.get("WORKER_SHARED_SECRET_PREVIOUS") ?? "";
const BUCKET = "user-documents";

const serviceClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

type UploadOperation = { id: string; storage_path: string; user_id: string };
type OrphanOperation = {
  id: string;
  storage_path: string;
  document_id: string | null;
  user_id: string | null;
};

async function hasLiveDocumentReference(
  storagePath: string,
): Promise<{ referenced: boolean; error: string | null; documentId?: string }> {
  const { data, error } = await serviceClient
    .from("documents")
    .select("id")
    .eq("storage_path", storagePath)
    .limit(1);
  if (error) return { referenced: false, error: error.message };
  return {
    referenced: Array.isArray(data) && data.length > 0,
    error: null,
    documentId: Array.isArray(data) && data.length > 0 ? data[0].id : undefined,
  };
}

async function processUploadOperation(
  row: UploadOperation,
): Promise<{ cleaned: boolean; deferred: boolean; error: boolean }> {
  if (!isSafeUserStoragePath(row.storage_path, row.user_id)) {
    console.error("[rayyan-cleanup] rejected unsafe upload operation path", row.id);
    const { error } = await serviceClient
      .from("upload_operations")
      .update({
        status: "blocked",
        error_message: "blocked: unsafe storage path; manual review required",
        updated_at: new Date().toISOString(),
      })
      .eq("id", row.id)
      .eq("status", "cleaning");
    return { cleaned: false, deferred: false, error: !!error };
  }

  const reference = await hasLiveDocumentReference(row.storage_path);
  if (reference.error) {
    await serviceClient.from("upload_operations")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", row.id).eq("status", "cleaning");
    return { cleaned: false, deferred: false, error: true };
  }
  if (reference.referenced) {
    const { error } = await serviceClient
      .from("upload_operations")
      .update({
        document_id: reference.documentId,
        status: "committed",
        updated_at: new Date().toISOString(),
      })
      .eq("id", row.id)
      .eq("status", "cleaning");
    return { cleaned: false, deferred: true, error: !!error };
  }

  const { error: removeError } = await serviceClient.storage.from(BUCKET).remove([row.storage_path]);
  if (removeError) {
    await serviceClient.from("upload_operations")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", row.id).eq("status", "cleaning");
    console.error("[rayyan-cleanup] temp object removal failed", row.id, removeError.message);
    return { cleaned: false, deferred: false, error: true };
  }

  const { error: updateError } = await serviceClient
    .from("upload_operations")
    .update({ status: "cleaned", updated_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("status", "cleaning");
  return { cleaned: !updateError, deferred: false, error: !!updateError };
}

async function processOrphan(
  row: OrphanOperation,
): Promise<{ cleaned: boolean; deferred: boolean; error: boolean }> {
  if (!row.user_id || !isSafeUserStoragePath(row.storage_path, row.user_id)) {
    console.error("[rayyan-cleanup] rejected unsafe orphan path", row.id);
    const { error } = await serviceClient
      .from("storage_orphan_outbox")
      .update({
        claimed_at: new Date().toISOString(),
        resolution_note: "blocked: unsafe storage path",
      })
      .eq("id", row.id)
      .is("resolved_at", null);
    return { cleaned: false, deferred: true, error: !!error };
  }

  const reference = await hasLiveDocumentReference(row.storage_path);
  if (reference.error) {
    await serviceClient.from("storage_orphan_outbox")
      .update({
        claimed_at: new Date().toISOString(),
        resolution_note: "retry pending: reference check failed",
      })
      .eq("id", row.id).is("resolved_at", null);
    return { cleaned: false, deferred: false, error: true };
  }
  if (reference.referenced) {
    const { error } = await serviceClient
      .from("storage_orphan_outbox")
      .update({
        resolved_at: new Date().toISOString(),
        resolution_note: "retained: storage path is still referenced by a document",
      })
      .eq("id", row.id)
      .is("resolved_at", null);
    return { cleaned: false, deferred: true, error: !!error };
  }

  const { error: removeError } = await serviceClient.storage.from(BUCKET).remove([row.storage_path]);
  if (removeError) {
    await serviceClient.from("storage_orphan_outbox")
      .update({
        claimed_at: new Date().toISOString(),
        resolution_note: "retry pending: storage removal failed",
      })
      .eq("id", row.id).is("resolved_at", null);
    console.error("[rayyan-cleanup] orphan object removal failed", row.id, removeError.message);
    return { cleaned: false, deferred: false, error: true };
  }

  const { error: updateError } = await serviceClient
    .from("storage_orphan_outbox")
    .update({
      resolved_at: new Date().toISOString(),
      resolution_note: "removed by scheduled cleanup worker",
    })
    .eq("id", row.id)
    .is("resolved_at", null);
  return { cleaned: !updateError, deferred: false, error: !!updateError };
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !WORKER_SHARED_SECRET) {
    console.error("[rayyan-cleanup] required environment is missing");
    return json({ error: "Service misconfigured." }, 500);
  }
  if (!workerSecretMatches(
    req.headers.get("X-Rayyan-Worker-Auth"),
    WORKER_SHARED_SECRET,
    WORKER_SHARED_SECRET_PREVIOUS,
  )) {
    return json({ error: "Forbidden." }, 403);
  }

  let body: Record<string, unknown> = {};
  try {
    const raw = await req.text();
    if (raw) body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }

  const batchSize = normalizeBatchSize(body.batchSize);
  const staleBefore = staleBeforeIso(Date.now());

  const [uploadClaim, orphanClaim] = await Promise.all([
    serviceClient.rpc("claim_stale_upload_operations", {
      p_stale_before: staleBefore,
      p_limit: batchSize,
    }),
    serviceClient.rpc("claim_storage_orphan_outbox", {
      p_stale_before: staleBefore,
      p_limit: batchSize,
    }),
  ]);
  if (uploadClaim.error || orphanClaim.error) {
    console.error("[rayyan-cleanup] claim RPC failed", {
      upload: !!uploadClaim.error,
      orphan: !!orphanClaim.error,
    });
    return json({ error: "Cleanup claim failed; claimed rows will be retried safely." }, 500);
  }

  const uploads = (uploadClaim.data ?? []) as UploadOperation[];
  const orphans = (orphanClaim.data ?? []) as OrphanOperation[];
  const uploadResults = await Promise.all(uploads.map(processUploadOperation));
  const orphanResults = await Promise.all(orphans.map(processOrphan));
  const all = [...uploadResults, ...orphanResults];

  const result = {
    processed: all.length,
    cleanedUploads: uploadResults.filter((x) => x.cleaned).length,
    cleanedOrphans: orphanResults.filter((x) => x.cleaned).length,
    deferred: all.filter((x) => x.deferred).length,
    errors: all.filter((x) => x.error).length,
    staleBefore,
  };
  console.log("[rayyan-cleanup] completed", result);
  return json(result);
});
