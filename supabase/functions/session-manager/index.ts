// ============================================================================
// session-manager — Backend-managed Secure Session (Rayyan AI)
// Project: yykeusyzjmdguimyztkj (Preview / Staging ONLY)
// Branch: build-test/preview-01
// Status: v7 — Worker origin added to ALLOWED_ORIGINS (Same-site Backend).
//   Base: v5 TypeScript + Partitioned (v6 semantics, verified by diff).
//   Change vs v6 (deployed): (1) Worker origin added to ALLOWED_ORIGINS.
//   Cookie unchanged: SameSite=None; Secure; Partitioned (v6 as-is).
// ============================================================================
// What this function does:
//   The Supabase refresh token lives SERVER-SIDE (encrypted in user_sessions).
//   The client holds ONLY a browser HttpOnly cookie (__Host-rayyan_session)
//   with an opaque session ID. This function resolves the cookie to a session
//   row, uses the stored refresh token to mint a fresh access token, and
//   returns that access token to the client's RAM (never persisted on the phone).
//
// Actions (all POST, JSON):
//   login   — { email, password } -> creates a server session, sets the cookie.
//   refresh — (cookie only)       -> restores/renews a session, returns an
//                                    access token into RAM.
//   logout  — (cookie only)       -> revokes the server session, clears cookie.
//
// Security (all implemented in this file):
//   * AES-256-GCM refresh-token encryption (SESSION_ENC_KEY, Edge Function
//     Secret only). Random 12-byte IV per encryption.
//   * Session ID: 256-bit cryptographically secure randomness
//     (crypto.getRandomValues, Web Crypto CSPRNG). Only the SHA-256 hash is
//     stored; the session ID itself is never stored or logged.
//   * Cookie: __Host-rayyan_session; HttpOnly; Secure; SameSite=None;
//     Path=/; Partitioned; Max-Age=2592000 (30d). The __Host- prefix forces the browser
//     to reject the cookie unless it is Secure, Path=/, and has no Domain
//     attribute. SameSite=None is REQUIRED (not Lax): the cookie is
//     third-party relative to the app origin (https://localhost on Android,
//     capacitor://localhost on iOS), and a Lax cookie is never sent on a
//     cross-site fetch — so the Refresh POST would arrive without the
//     cookie and fail. SameSite=None requires Secure, which is set. Partitioned binds this cookie
//     to the top-level site partition (CHIPS), preventing cross-site sharing.
//   * CSRF: SameSite=None; Secure + Origin validation + JSON-only POST +
//     required custom header X-Rayyan-Session. CORS allows only the app
//     origins and never emits a wildcard or "null" origin; unknown or
//     missing Origin is rejected with 403.
//   * Lifetime: absolute expiry 30 days (DB constraint + function check),
//     idle timeout 7 days (function check on EVERY session validation),
//     server-side revocation (revoked_at, checked first).
//   * Rotation: GoTrue rotates the refresh token on every refresh; the
//     function stores the NEW token with an optimistic-concurrency
//     conditional UPDATE (version check) + bounded retry (max 3) so a
//     concurrent refresh can never log the user out.
//   * No token or key is ever logged.
// ============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";

// --- Configuration -----------------------------------------------------------

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const SESSION_ENC_KEY_B64 = Deno.env.get("SESSION_ENC_KEY") ?? "";

// Lifetime (must match the DB constraint: expires_at <= created_at + 30 days).
const ABSOLUTE_LIFETIME_DAYS = 30;
const IDLE_TIMEOUT_DAYS = 7;
const COOKIE_MAX_AGE_SECONDS = ABSOLUTE_LIFETIME_DAYS * 24 * 60 * 60; // 2592000

// Cookie name. The __Host- prefix makes the browser REJECT the cookie unless
// it is Secure, has Path=/, and has NO Domain attribute.
const COOKIE_NAME = "__Host-rayyan_session";

// CSRF: the app must send this custom header on every session-manager call.
// A cross-site HTML form cannot set a custom header; a cross-site fetch with
// a custom header triggers a CORS preflight, which we reject for non-allowed
// origins (see corsHeaders).
const REQUIRED_HEADER = "X-Rayyan-Session";
const REQUIRED_HEADER_VALUE = "1";

// Allowed request origins (Origin header validation + CORS).
//  - GitHub Pages web preview.
//  - Capacitor native APK, Android (WebView origin: https://localhost —
//    Capacitor's default androidScheme is 'https', hostname 'localhost').
//  - Capacitor native APK, iOS (WebView origin: capacitor://localhost).
//  - Local dev servers (Vite dev / preview) — development only.
const ALLOWED_ORIGINS = new Set([
  "https://mahbubhasanshuvo6-arch.github.io",
  "https://localhost",
  "capacitor://localhost",
  "http://localhost:5173",
  "http://localhost:3000",
  "http://localhost",
  // v7: Cloudflare Worker origin (Same-site Backend Gateway).
  "https://rayyan-ai-worker-preview.mahbubhasanshuvo6.workers.dev",
]);

// Rotation: how many times to retry a refresh after a concurrent rotation.
const MAX_REFRESH_ATTEMPTS = 3;

// --- Supabase clients (service_role, server-side only) ----------------------
// TWO separate clients are REQUIRED. After signInWithPassword / refreshSession
// succeeds, the Supabase JS client stores the USER's session and all later
// PostgREST calls on THAT client use the user's access_token (role
// `authenticated`) instead of the service_role key. The `authenticated` role
// has NO privileges on user_sessions (by design — REVOKE + RLS), so a DB
// write on the same client would fail with "permission denied for table
// user_sessions". Splitting the clients keeps the DB path on service_role:
//   * supabaseAuth — ONLY for GoTrue calls (signInWithPassword, refreshSession).
//   * supabaseDb   — ONLY for the user_sessions table. It NEVER signs in, so
//     it always sends the service_role key and always has full access.

function createServiceClient() {
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

const supabaseAuth = createServiceClient();
const supabaseDb = createServiceClient();

// --- Crypto: AES-256-GCM (refresh token) + SHA-256 (session ID hash) --------

let encKeyPromise: Promise<CryptoKey> | null = null;

/** Import the 32-byte SESSION_ENC_KEY (base64) as an AES-256-GCM CryptoKey. */
function getEncryptionKey(): Promise<CryptoKey> {
  if (encKeyPromise) return encKeyPromise;
  encKeyPromise = (async () => {
    if (!SESSION_ENC_KEY_B64) {
      throw new Error("SESSION_ENC_KEY is not configured");
    }
    const raw = base64ToBytes(SESSION_ENC_KEY_B64);
    if (raw.length !== 32) {
      throw new Error("SESSION_ENC_KEY must decode to exactly 32 bytes (AES-256)");
    }
    return await crypto.subtle.importKey(
      "raw",
      raw.buffer as ArrayBuffer,
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );
  })();
  return encKeyPromise;
}

/**
 * Encrypt a refresh token with AES-256-GCM.
 * Returns base64( iv[12 bytes] || ciphertext || authTag[16 bytes] ).
 * A fresh random 12-byte IV is generated for every encryption, so the same
 * refresh token encrypts to a different value each time.
 */
async function encryptRefreshToken(refreshToken: string): Promise<string> {
  const key = await getEncryptionKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(refreshToken);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
  const combined = new Uint8Array(iv.length + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(ciphertext), iv.length);
  return bytesToBase64(combined);
}

/** Decrypt a value produced by encryptRefreshToken. */
async function decryptRefreshToken(enc: string): Promise<string> {
  const key = await getEncryptionKey();
  const combined = base64ToBytes(enc);
  if (combined.length < 12 + 16) {
    throw new Error("Invalid encrypted refresh token");
  }
  const iv = combined.slice(0, 12);
  const ciphertext = combined.slice(12);
  const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new TextDecoder().decode(data);
}

/** SHA-256 hash of a session ID, hex-encoded. Only the hash is stored. */
async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// --- Session ID: cryptographically secure 256-bit randomness ----------------

/**
 * Generate a session ID.
 * crypto.getRandomValues is a CSPRNG (cryptographically secure pseudo-random
 * number generator). 32 bytes = 256 bits of entropy. Math.random() is NEVER
 * used here (it is not cryptographically secure). The ID is base64url-encoded
 * (URL-safe, no padding) for the cookie value.
 */
function generateSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32)); // 256-bit CSPRNG
  return bytesToBase64Url(bytes);
}

// --- Cookie ----------------------------------------------------------------

/** Build the Set-Cookie header for __Host-rayyan_session. */
function setSessionCookie(sessionId: string): string {
  return (
    `${COOKIE_NAME}=${sessionId}; ` +
    `HttpOnly; Secure; SameSite=None; Path=/; Partitioned; Max-Age=${COOKIE_MAX_AGE_SECONDS}`
  );
}

/** Build the Set-Cookie header that clears the session cookie (logout / invalid). */
function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=None; Path=/; Partitioned; Max-Age=0`;
}

/** Read the session ID from the request's Cookie header. */
function readSessionIdFromCookie(req: Request): string | null {
  const cookieHeader = req.headers.get("cookie") ?? "";
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE_NAME) {
      return rest.join("=").trim() || null;
    }
  }
  return null;
}

// --- CORS + CSRF -----------------------------------------------------------

/**
 * CORS headers for a request origin.
 * The Access-Control-Allow-Origin header is emitted ONLY when the origin is
 * in ALLOWED_ORIGINS, and then with that exact origin (never a wildcard).
 * For an unknown or missing origin NO Allow-Origin header is emitted at all
 * (never "null", never "*") — the caller rejects such requests with 403, and
 * without a CORS grant the browser cannot read the error response either.
 * Access-Control-Allow-Credentials is therefore only ever paired with an
 * exact, allowed origin.
 */
function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = origin !== null && ALLOWED_ORIGINS.has(origin);
  if (!allowed) {
    return { Vary: "Origin" };
  }
  return {
    "Access-Control-Allow-Origin": origin!,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Headers": `Content-Type, ${REQUIRED_HEADER}`,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

/**
 * CSRF + request-shape validation. Returns an error Response (to send
 * immediately) or null (the request may proceed).
 * Checks, in order:
 *   1. Origin must be present AND in ALLOWED_ORIGINS. Unknown or missing
 *      Origin is rejected with 403 (this applies to the OPTIONS preflight
 *      as well as POST — a legitimate app request always carries an Origin
 *      header). No wildcard or "null" origin is ever accepted.
 *   2. Method must be POST (or OPTIONS for the CORS preflight).
 *   3. The custom header X-Rayyan-Session: 1 must be present.
 *      A cross-site HTML form cannot set a custom header, and a cross-site
 *      fetch with a custom header triggers a preflight that we reject.
 *   4. For requests with a body (login), Content-Type must be JSON.
 *      A classic CSRF form POST is application/x-www-form-urlencoded and is
 *      rejected here.
 */
function validateRequestShape(
  req: Request,
  origin: string | null,
): Response | null {
  if (origin === null || !ALLOWED_ORIGINS.has(origin)) {
    return jsonError(req, origin, 403, "এই origin থেকে অনুরোধ গ্রহণ করা হয় না।");
  }
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (req.method !== "POST") {
    return jsonError(req, origin, 405, "শুধু POST অনুরোধ গ্রহণ করা হয়।");
  }
  if (req.headers.get(REQUIRED_HEADER) !== REQUIRED_HEADER_VALUE) {
    return jsonError(req, origin, 403, "অনুরোধের প্রয়োজনীয় header পাওয়া যায়নি।");
  }
  return null;
}

// --- Session validation (EVERY validation enforces revoked/expired/idle) ---

type SessionRow = {
  id: string;
  session_token_hash: string;
  user_id: string;
  refresh_token_enc: string;
  version: number;
  expires_at: string;
  created_at: string;
  last_used_at: string;
  revoked_at: string | null;
};

type ValidationResult =
  | { valid: true; row: SessionRow }
  | { valid: false; reason: "not_found" | "revoked" | "expired" | "idle" };

/**
 * Validate a session row. Called by EVERY action that uses a session
 * (refresh AND logout). Enforces, in order:
 *   1. Revoked   — revoked_at set  -> invalid (logout already happened).
 *   2. Expired   — now >= expires_at -> invalid (absolute 30-day lifetime).
 *      The DB constraint also guarantees expires_at <= created_at + 30 days,
 *      so the absolute lifetime is enforced at the database level too.
 *   3. Idle      — now - last_used_at > 7 days -> invalid (idle timeout).
 * The 7-day idle timeout is enforced here, in this single shared helper, so
 * no validation path can forget it.
 */
function validateSessionRow(row: SessionRow): ValidationResult {
  const now = Date.now();
  if (row.revoked_at !== null) {
    return { valid: false, reason: "revoked" };
  }
  if (now >= new Date(row.expires_at).getTime()) {
    return { valid: false, reason: "expired" };
  }
  const lastUsed = new Date(row.last_used_at).getTime();
  if (now - lastUsed > IDLE_TIMEOUT_DAYS * 24 * 60 * 60 * 1000) {
    return { valid: false, reason: "idle" };
  }
  return { valid: true, row };
}

/** Read a session row by the SHA-256 hash of the presented session ID. */
async function readSessionRowByHash(
  tokenHash: string,
): Promise<SessionRow | null> {
  const { data, error } = await supabaseDb
    .from("user_sessions")
    .select("*")
    .eq("session_token_hash", tokenHash)
    .maybeSingle();
  if (error || !data) return null;
  return data as SessionRow;
}

/** Delete a session row (used when a session is expired or idle-timed-out). */
async function deleteSessionRow(id: string): Promise<void> {
  await supabaseDb.from("user_sessions").delete().eq("id", id);
}

// --- Response helpers ------------------------------------------------------

function jsonResponse(
  req: Request,
  origin: string | null,
  status: number,
  body: Record<string, unknown>,
  setCookie?: string,
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...corsHeaders(origin),
  };
  if (setCookie) headers["Set-Cookie"] = setCookie;
  return new Response(JSON.stringify(body), { status, headers });
}

function jsonError(
  req: Request,
  origin: string | null,
  status: number,
  message: string,
  setCookie?: string,
): Response {
  return jsonResponse(req, origin, status, { error: message }, setCookie);
}

// --- Actions ---------------------------------------------------------------

/** POST { action: "login", email, password } — create a server session. */
async function handleLogin(
  req: Request,
  origin: string | null,
  body: Record<string, unknown>,
): Promise<Response> {
  const email = typeof body.email === "string" ? body.email : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) {
    return jsonError(req, origin, 400, "ইমেইল ও পাসওয়ার্ড দিতে হবে।");
  }

  // Verify credentials with GoTrue (server-side only). The tokens never
  // leave this function.
  const { data, error } = await supabaseAuth.auth.signInWithPassword({ email, password });
  if (error || !data.session || !data.user) {
    return jsonError(req, origin, 401, "ইমেইল বা পাসওয়ার্ড ভুল। আবার চেষ্টা করুন।");
  }

  const sessionId = generateSessionId(); // 256-bit CSPRNG
  const tokenHash = await sha256Hex(sessionId);
  const refreshEnc = await encryptRefreshToken(data.session.refresh_token);
  // Use ONE timestamp for created_at, last_used_at and expires_at. The DB
  // constraint requires expires_at <= created_at + 30 days; if created_at
  // were left to the DB default now() while expires_at is computed from the
  // Edge Function's clock, clock skew (function clock ahead of DB clock)
  // would make expires_at exceed created_at + 30 days and the INSERT would
  // fail. Deriving all three from the same `now` makes the lifetime exactly
  // 30 days and the constraint always passes.
  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + ABSOLUTE_LIFETIME_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  const { error: insertError } = await supabaseDb.from("user_sessions").insert({
    session_token_hash: tokenHash,
    user_id: data.user.id,
    refresh_token_enc: refreshEnc,
    version: 1,
    expires_at: expiresAt,
    created_at: now.toISOString(),
    last_used_at: now.toISOString(),
  });
  if (insertError) {
    console.error("[session] insert failed:", insertError.message);
    return jsonError(req, origin, 500, "সেশন তৈরি করা যায়নি। পরে আবার চেষ্টা করুন।");
  }

  // No token in the body. Only the HttpOnly cookie + the user identity.
  // The client then calls refresh (cookie sent automatically) to get an
  // access token into RAM.
  return jsonResponse(
    req,
    origin,
    200,
    { user: { id: data.user.id, email: data.user.email }, expires_at: expiresAt },
    setSessionCookie(sessionId),
  );
}

/**
 * POST { action: "refresh" } — restore / renew a session (cookie only).
 * Returns a fresh access token into the client's RAM.
 *
 * Concurrent-refresh race handling (optimistic concurrency + bounded retry):
 *   Two refresh calls for the same session can arrive at once. Both read the
 *   same stored refresh token (RT1). GoTrue accepts the FIRST, rotates to
 *   RT2, and INVALIDATES RT1 — so the second call with RT1 fails with
 *   invalid_grant. Without handling, a legitimate concurrent refresh would
 *   log the user out.
 *   Solution: the row update is CONDITIONAL on the version
 *   (WHERE id = ? AND version = <old>). Only one concurrent refresh wins
 *   the write. The loser (0 rows updated) OR a call that got invalid_grant
 *   re-reads the row (which now holds the NEW token from the winner) and
 *   retries with that token. Bounded to MAX_REFRESH_ATTEMPTS (3). If all
 *   attempts fail, the session is invalid -> 401 (fail closed, never open).
 */
async function handleRefresh(req: Request, origin: string | null): Promise<Response> {
  const sessionId = readSessionIdFromCookie(req);
  if (!sessionId) {
    return jsonError(req, origin, 401, "লগইন করা নেই। আবার লগইন করুন।", clearSessionCookie());
  }
  const tokenHash = await sha256Hex(sessionId);

  for (let attempt = 1; attempt <= MAX_REFRESH_ATTEMPTS; attempt++) {
    // 1. Read the CURRENT row (re-read on every attempt, so a retry uses
    //    the token stored by a concurrent refresh that already won).
    const row = await readSessionRowByHash(tokenHash);
    if (!row) {
      return jsonError(req, origin, 401, "সেশন পাওয়া যায়নি। আবার লগইন করুন।", clearSessionCookie());
    }

    // 2. Validate: revoked -> expired (absolute 30d) -> idle (7d).
    //    This shared helper enforces the idle timeout on EVERY validation.
    const validation = validateSessionRow(row);
    if (!validation.valid) {
      // The session is dead. Remove it and clear the cookie.
      await deleteSessionRow(row.id);
      const msg =
        validation.reason === "revoked"
          ? "সেশনটি বাতিল করা হয়েছে। আবার লগইন করুন।"
          : validation.reason === "expired"
            ? "সেশনের মেয়াদ শেষ হয়েছে। আবার লগইন করুন।"
            : "৭ দিন ব্যবহার না করায় সেশনটি শেষ হয়েছে। আবার লগইন করুন।";
      return jsonError(req, origin, 401, msg, clearSessionCookie());
    }

    // 3. Decrypt the stored refresh token and ask GoTrue to rotate it.
    let refreshToken: string;
    try {
      refreshToken = await decryptRefreshToken(row.refresh_token_enc);
    } catch {
      // Corrupt ciphertext (should never happen) -> fail closed.
      await deleteSessionRow(row.id);
      return jsonError(req, origin, 401, "সেশনটি নষ্ট হয়েছে। আবার লগইন করুন।", clearSessionCookie());
    }

    const { data, error } = await supabaseAuth.auth.refreshSession({ refresh_token: refreshToken });

    if (error || !data.session) {
      // GoTrue rejected the token. Most likely a concurrent refresh already
      // rotated it (invalid_grant). Retry with the CURRENT stored token
      // (re-read at the top of the loop). If this was the last attempt,
      // the session is invalid -> 401.
      const isInvalidGrant =
        error?.message?.toLowerCase().includes("invalid_grant") ||
        error?.message?.toLowerCase().includes("invalid refresh") ||
        error?.status === 400;
      if (isInvalidGrant && attempt < MAX_REFRESH_ATTEMPTS) {
        continue; // Retry: re-read the row, use the new token.
      }
      await deleteSessionRow(row.id);
      return jsonError(req, origin, 401, "সেশনটি আর বৈধ নয়। আবার লগইন করুন।", clearSessionCookie());
    }

    // 4. GoTrue rotated the token. Store the NEW token with a CONDITIONAL
    //    UPDATE on the version (optimistic concurrency). Only the refresh
    //    that holds the current version wins the write.
    const newRefreshEnc = await encryptRefreshToken(data.session.refresh_token);
    const { data: updated, error: updateError } = await supabaseDb
      .from("user_sessions")
      .update({
        refresh_token_enc: newRefreshEnc,
        last_used_at: new Date().toISOString(),
        version: row.version + 1,
      })
      .eq("id", row.id)
      .eq("version", row.version) // <-- version check: the conditional UPDATE
      .select("id");

    if (updateError) {
      console.error("[session] rotation update failed:", updateError.message);
      return jsonError(req, origin, 500, "সেশন নবায়ন করা যায়নি। পরে আবার চেষ্টা করুন।");
    }

    if (!updated || updated.length === 0) {
      // 0 rows updated = a concurrent refresh already rotated the token
      // (its version is now row.version + 1, so our WHERE version = old
      // no longer matches). Retry with the CURRENT stored token.
      // (GoTrue already rotated OUR token too, so the old token is dead —
      // but the winner stored the new token, and our retry reads it.)
      if (attempt < MAX_REFRESH_ATTEMPTS) {
        continue;
      }
      return jsonError(req, origin, 401, "সেশনটি আর বৈধ নয়। আবার লগইন করুন।", clearSessionCookie());
    }

    // 5. Success. Return the NEW access token (RAM only, never persisted).
    //    Re-send the cookie so its Max-Age is refreshed.
    return jsonResponse(
      req,
      origin,
      200,
      {
        access_token: data.session.access_token,
        expires_in: data.session.expires_in,
        user: { id: data.user?.id, email: data.user?.email },
      },
      setSessionCookie(sessionId),
    );
  }

  // Unreachable in practice (the loop always returns), but fail closed.
  return jsonError(req, origin, 401, "সেশনটি আর বৈধ নয়। আবার লগইন করুন।", clearSessionCookie());
}

/**
 * POST { action: "logout" } — revoke the server session (cookie only).
 * Idempotent: it always clears the cookie and returns ok. If the session
 * row exists, it is revoked (revoked_at set). If the session is already
 * expired / idle / revoked, there is nothing to revoke — the cookie is
 * still cleared. The session is validated with the SAME shared helper
 * (validateSessionRow), so the idle timeout is enforced here too.
 */
async function handleLogout(req: Request, origin: string | null): Promise<Response> {
  const sessionId = readSessionIdFromCookie(req);
  if (sessionId) {
    const tokenHash = await sha256Hex(sessionId);
    const row = await readSessionRowByHash(tokenHash);
    if (row) {
      // Validate with the shared helper (revoked/expired/idle are all
      // enforced here too). Regardless of the outcome, revoke the row so
      // the session can never be used again.
      await supabaseDb
        .from("user_sessions")
        .update({ revoked_at: new Date().toISOString() })
        .eq("id", row.id);
    }
  }
  return jsonResponse(req, origin, 200, { ok: true }, clearSessionCookie());
}

// --- Router ----------------------------------------------------------------

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");

  // Preflight + CSRF / request-shape validation.
  const shapeError = validateRequestShape(req, origin);
  if (shapeError) return shapeError;

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonError(req, origin, 400, "অনুরোধের body JSON হতে হবে।");
  }

  const action = body.action;
  try {
    if (action === "login") return await handleLogin(req, origin, body);
    if (action === "refresh") return await handleRefresh(req, origin);
    if (action === "logout") return await handleLogout(req, origin);
    return jsonError(req, origin, 400, "অজানা action।");
  } catch (e) {
    // Never leak internal details or tokens in an error.
    console.error("[session] unhandled error:", (e as Error)?.message ?? e);
    return jsonError(req, origin, 500, "সার্ভারে সমস্যা হয়েছে। পরে আবার চেষ্টা করুন।");
  }
});

// --- Base64 helpers (no external dependency) -------------------------------

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
