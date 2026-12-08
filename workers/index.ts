// ============================================================================
// Rayyan AI Preview Worker — same-site proxy (Cloudflare Workers)
// Project: yykeusyzjmdguimyztkj (Preview / Staging ONLY)
// Branch: build-test/preview-01
// Scope: serves the Preview frontend (Workers Static Assets) and proxies
//   /functions/v1/* to the fixed Supabase upstream, so the session cookie
//   is first-party. No open proxy. WORKER_SHARED_SECRET is injected on the
//   browser proxy route only for process-document; the scheduled event uses
//   it separately for the internal cleanup function. Neither is logged.
//   Deploy only with MD's separate approval.
// ============================================================================
// Rules (Same-site Plan §6.6/§6.7/§6.10/§6.11 + MD's implementation order):
//   * Upstream is HARDCODED (never from the request) — SSRF guard.
//   * Only the allowlisted endpoints are proxied; anything else is 404.
//   * Per-endpoint HTTP method allowlist (derived from the Edge Function
//     sources); other methods are 405.
//   * Origin is enforced on actual requests: an unknown Origin is a hard
//     403 (not just a missing CORS header); a missing Origin is 403 for
//     every method except GET/HEAD (same-origin GETs do not send Origin).
//   * OPTIONS preflight is answered by the Worker (never proxied upstream):
//     Origin, the requested method and every requested header are validated;
//     any failure is a hard 403.
//   * Upstream fetch uses redirect: "error" so credentials never follow a
//     redirect to another origin. A failed fetch is 502 (fail-closed).
//   * Response body is STREAMED through (never buffered) — SSE passthrough.
//   * Set-Cookie is forwarded with getAll("Set-Cookie") + append() per
//     cookie (never set(), never plain-object serialize). A Set-Cookie with
//     a Domain attribute is dropped (__Host- cookies must not have Domain).
//   * Upstream 429 is forwarded as-is (status + Retry-After).
//   * No secret, cookie, token, Authorization header, request body or
//     response body is ever logged.
//   * Worker-only authentication for process-document: the Worker injects
//     X-Rayyan-Worker-Auth from the WORKER_SHARED_SECRET environment
//     secret, for that route only. A client-supplied X-Rayyan-Worker-Auth
//     header is never forwarded (it is not in FORWARD_REQUEST_HEADERS).
//     If the secret is not configured, process-document requests fail
//     closed with 500 instead of being proxied.
// ============================================================================

// --- Fixed upstream (deploy-time constant; never from user input) ------------
const UPSTREAM = "https://yykeusyzjmdguimyztkj.supabase.co";

// --- Worker environment --------------------------------------------------------
// WORKER_SHARED_SECRET is set as a Cloudflare Worker secret (never in source
// code). Browser proxy calls inject it only for process-document. The
// scheduled handler also sends it to cleanup-document-operations. The
// publishable gateway key is a public-safe Worker variable, not a secret.
// WORKER_SHARED_SECRET_PREVIOUS is only set on the Supabase function side.
interface Env {
  WORKER_SHARED_SECRET: string;
  SUPABASE_PUBLISHABLE_KEY: string;
}

// --- Endpoint allowlist ------------------------------------------------------
// Exact-path endpoints (no sub-paths). Methods derived from the Edge Function
// sources (ref build-test/preview-01):
//   session-manager: POST only — validateRequestShape() returns 405 for any
//     other method (supabase/functions/session-manager/index.ts).
//   gemini-chat: GET, POST — its CORS Allow-Methods is "GET, POST, OPTIONS"
//     and the handler does not 405 GET (supabase/functions/gemini-chat/index.ts).
//     The frontend only uses POST; GET is allowed because the function allows it.
//   agent-run: POST only — the handler returns 405 for any other method
//     (supabase/functions/agent-run/index.ts).
//   process-document: POST only — the handler returns 405 for any other
//     method (supabase/functions/process-document/index.ts). Requires the
//     Worker secret (X-Rayyan-Worker-Auth) and a valid user JWT.
const EXACT_ENDPOINTS: Record<string, ReadonlySet<string>> = {
  "/functions/v1/session-manager": new Set(["POST"]),
  "/functions/v1/gemini-chat": new Set(["GET", "POST"]),
  "/functions/v1/agent-run": new Set(["POST"]),
  "/functions/v1/process-document": new Set(["POST"]),
};
// admin-api routes on URL sub-paths (/stats, /settings, /users/grant,
// /projects/:id, /memory, /knowledge, /usage, /events, /documents, ... —
// see supabase/functions/admin-api/index.ts and
// src/components/admin/AdminPanel.tsx), so its allowlist is the base path
// plus any sub-path under it. The admin-api function itself validates the
// sub-path against its own route table and returns 404 for unknown sub-paths.
const ADMIN_API_BASE = "/functions/v1/admin-api";
const ADMIN_API_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "POST",
  "PUT",
  "DELETE",
]);

// --- CORS --------------------------------------------------------------------
// Fixed origins besides the Worker's own origin (derived per request from
// new URL(request.url).origin). Exact match only — no wildcard, no pattern.
const EXTRA_ALLOWED_ORIGINS: ReadonlySet<string> = new Set([
  "https://localhost", // Android Capacitor WebView
  "capacitor://localhost", // iOS Capacitor WebView (future)
]);

// Headers the browser may ask for in a preflight (exact list).
// Idempotency-Key is NOT implemented (Plan §6.11, optional/future).
const ALLOWED_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  "content-type",
  "authorization",
  "x-rayyan-session",
  "apikey",
]);

// Request headers forwarded upstream. Origin is forwarded because
// session-manager and gemini-chat both require a present, allowed Origin
// (their validateRequestShape / handler returns 403 without it); the Worker
// has already validated the Origin above, so forwarding it is safe.
// (Plan §6.6 request allowlist + §6.10 D.)
// "apikey" is forwarded so the Supabase gateway accepts the publishable key
// (the frontend sends it with every process-document call).
const FORWARD_REQUEST_HEADERS = [
  "origin",
  "cookie",
  "content-type",
  "authorization",
  "x-rayyan-session",
  "apikey",
] as const;

// Response headers forwarded to the browser (besides Set-Cookie, below).
const FORWARD_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "retry-after",
] as const;

// --- Helpers -----------------------------------------------------------------

/** Methods allowed for a path, or null when the path is not proxied. */
function allowedMethodsForPath(pathname: string): ReadonlySet<string> | null {
  const exact = EXACT_ENDPOINTS[pathname];
  if (exact) return exact;
  if (
    pathname === ADMIN_API_BASE ||
    pathname.startsWith(ADMIN_API_BASE + "/")
  ) {
    return ADMIN_API_METHODS;
  }
  return null;
}

function isAllowedOrigin(origin: string, selfOrigin: string): boolean {
  return origin === selfOrigin || EXTRA_ALLOWED_ORIGINS.has(origin);
}

function jsonError(
  status: number,
  message: string,
  origin: string | null,
  selfOrigin: string,
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Vary: "Origin",
  };
  if (origin !== null && isAllowedOrigin(origin, selfOrigin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
  }
  return new Response(JSON.stringify({ error: message }), { status, headers });
}

/** A Set-Cookie value carries a Domain attribute (must be dropped for __Host- cookies). */
function hasDomainAttribute(cookie: string): boolean {
  const parts = cookie.split(";");
  // parts[0] is "name=value"; every later part is an attribute.
  for (let i = 1; i < parts.length; i++) {
    const attr = parts[i].trim().toLowerCase();
    if (attr === "domain" || attr.startsWith("domain=")) return true;
  }
  return false;
}

/**
 * OPTIONS preflight — answered by the Worker, never proxied upstream.
 * Validates the Origin, the requested method and every requested header.
 * Any failure is a hard 403 (not a header-less 204).
 */
function handlePreflight(
  req: Request,
  methods: ReadonlySet<string>,
  origin: string,
  selfOrigin: string,
): Response {
  const forbidden = (msg: string): Response =>
    new Response(JSON.stringify({ error: msg }), {
      status: 403,
      headers: { "Content-Type": "application/json", Vary: "Origin" },
    });

  if (!isAllowedOrigin(origin, selfOrigin)) {
    return forbidden("Forbidden");
  }
  const requestedMethod = (req.headers.get("Access-Control-Request-Method") ?? "")
    .trim()
    .toUpperCase();
  if (!requestedMethod || !methods.has(requestedMethod)) {
    return forbidden("Forbidden");
  }
  const requestedHeaders = req.headers.get("Access-Control-Request-Headers") ?? "";
  for (const raw of requestedHeaders.split(",")) {
    const name = raw.trim().toLowerCase();
    if (!name) continue;
    if (!ALLOWED_REQUEST_HEADERS.has(name)) {
      return forbidden("Forbidden");
    }
  }
  const allowedMethods = [...methods, "OPTIONS"].join(", ");
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": allowedMethods,
      // Derived from ALLOWED_REQUEST_HEADERS so the two can never drift
      // (a hardcoded list here once omitted "apikey" while the set allowed it).
      "Access-Control-Allow-Headers": [...ALLOWED_REQUEST_HEADERS].join(", "),
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    },
  });
}

// --- Entry point -------------------------------------------------------------

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const selfOrigin = url.origin;

    // 1. Path allowlist — anything else is 404 (never proxied upstream).
    //    run_worker_first means non-API paths normally never reach this code;
    //    this is the safety net.
    const methods = allowedMethodsForPath(pathname);
    if (methods === null) {
      const origin = request.headers.get("Origin");
      return jsonError(404, "Not found", origin, selfOrigin);
    }

    const origin = request.headers.get("Origin");

    // 2. OPTIONS preflight — answered here, never proxied upstream.
    if (request.method === "OPTIONS") {
      if (origin === null) {
        return new Response(JSON.stringify({ error: "Forbidden" }), {
          status: 403,
          headers: { "Content-Type": "application/json", Vary: "Origin" },
        });
      }
      return handlePreflight(request, methods, origin, selfOrigin);
    }

    // 3. Origin enforcement on actual requests — a hard 403, not just a
    //    missing CORS header. A missing Origin is allowed only for GET/HEAD
    //    (same-origin GETs do not send Origin); every mutation requires one.
    if (origin !== null && !isAllowedOrigin(origin, selfOrigin)) {
      return jsonError(403, "Forbidden", origin, selfOrigin);
    }
    if (
      origin === null &&
      request.method !== "GET" &&
      request.method !== "HEAD"
    ) {
      return jsonError(403, "Forbidden", origin, selfOrigin);
    }

    // 4. Per-endpoint method allowlist.
    if (!methods.has(request.method)) {
      return jsonError(405, "Method not allowed", origin, selfOrigin);
    }

    // 5. Proxy to the fixed upstream. redirect: "error" so credentials can
    //    never follow a redirect to another origin.
    const upstreamUrl = UPSTREAM + pathname + url.search;
    const upstreamHeaders = new Headers();
    for (const name of FORWARD_REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value !== null) upstreamHeaders.set(name, value);
    }
    // Worker-only authentication for process-document: inject the shared
    // secret from the Worker environment. The client never supplies this
    // header (it is not in FORWARD_REQUEST_HEADERS, so a client-supplied
    // value is dropped by the loop above); only the Worker can set it.
    // Other routes do not receive it. Fail closed if the secret is missing.
    if (pathname === "/functions/v1/process-document") {
      if (!env.WORKER_SHARED_SECRET) {
        return jsonError(500, "Service misconfigured", origin, selfOrigin);
      }
      upstreamHeaders.set("X-Rayyan-Worker-Auth", env.WORKER_SHARED_SECRET);
    }
    let upstreamRes: Response;
    try {
      // Buffer the request body first — do NOT forward request.body as a
      // stream. A streamed body can hang the upstream fetch (POST login
      // hung with no response). The allowlisted endpoints only send small
      // JSON bodies, so buffering is safe. Response body stays streamed.
      const upstreamBody =
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : await request.arrayBuffer();
      upstreamRes = await fetch(upstreamUrl, {
        method: request.method,
        headers: upstreamHeaders,
        body: upstreamBody,
        redirect: "error",
      });
    } catch (err) {
      // TEMPORARY DIAGNOSTIC LOGGING (2026-12-07, MD approved): the upstream
      // fetch is failing with 502 "Upstream unavailable". Log the error
      // name/message/cause ONLY (never headers, cookies, tokens or body)
      // so Cloudflare Worker logs reveal WHY the fetch throws.
      // Remove after diagnosis. Fail-closed behaviour unchanged.
      const e = err instanceof Error ? err : new Error(String(err));
      const cause = (e as Error & { cause?: unknown }).cause;
      const causeMsg =
        cause instanceof Error
          ? `${cause.name}: ${cause.message}`
          : cause !== undefined
            ? String(cause)
            : undefined;
      console.error(
        `[rayyan-diag] upstream fetch failed url=${upstreamUrl} name=${e.name} message=${e.message}` +
          (causeMsg ? ` cause=${causeMsg}` : ""),
      );
      // Network error / redirect / upstream unreachable — fail-closed.
      return jsonError(502, "Upstream unavailable", origin, selfOrigin);
    }

    // 6. Build the response. The body is STREAMED through (never buffered),
    //    so SSE (gemini-chat) passes through unchanged.
    const outHeaders = new Headers();
    for (const name of FORWARD_RESPONSE_HEADERS) {
      const value = upstreamRes.headers.get(name);
      if (value !== null) outHeaders.set(name, value);
    }
    // Set-Cookie: every value separately (getAll + append). Never set()
    // (it collapses duplicates) and never serialize to a plain object
    // (duplicate Set-Cookie headers are lost). A cookie carrying a Domain
    // attribute is dropped (Plan §6.6; __Host- cookies must not have one).
    // getAll("Set-Cookie") is supported in Cloudflare Workers for Set-Cookie.
    for (const cookie of upstreamRes.headers.getAll("Set-Cookie")) {
      if (hasDomainAttribute(cookie)) continue;
      outHeaders.append("Set-Cookie", cookie);
    }
    if (origin !== null && isAllowedOrigin(origin, selfOrigin)) {
      outHeaders.set("Access-Control-Allow-Origin", origin);
      outHeaders.set("Access-Control-Allow-Credentials", "true");
    }
    outHeaders.set("Vary", "Origin");

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers: outHeaders,
    });
  },

  // Internal scheduled maintenance; not exposed through the browser fetch allowlist.
  async scheduled(_controller: unknown, env: Env): Promise<void> {
    if (!env.WORKER_SHARED_SECRET || !env.SUPABASE_PUBLISHABLE_KEY) {
      console.error("[rayyan-cleanup] scheduled cleanup is not configured");
      return;
    }
    try {
      const response = await fetch(UPSTREAM + "/functions/v1/cleanup-document-operations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": env.SUPABASE_PUBLISHABLE_KEY,
          "X-Rayyan-Worker-Auth": env.WORKER_SHARED_SECRET,
        },
        body: JSON.stringify({ batchSize: 25 }),
        redirect: "error",
      });
      if (!response.ok) {
        console.error("[rayyan-cleanup] invocation failed status=" + response.status);
        return;
      }
      const result = await response.json() as {
        processed?: number; cleanedUploads?: number; cleanedOrphans?: number;
        deferred?: number; errors?: number;
      };
      console.log("[rayyan-cleanup] run", {
        processed: result.processed ?? 0,
        cleanedUploads: result.cleanedUploads ?? 0,
        cleanedOrphans: result.cleanedOrphans ?? 0,
        deferred: result.deferred ?? 0,
        errors: result.errors ?? 0,
      });
    } catch (error) {
      console.error("[rayyan-cleanup] invocation failed", error instanceof Error ? error.message : "unknown");
    }
  },
};
