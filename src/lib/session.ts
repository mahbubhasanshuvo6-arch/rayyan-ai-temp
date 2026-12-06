// ---------------------------------------------------------------------------
// session.ts — Backend-managed session (Rayyan AI).
// The Supabase refresh token lives SERVER-SIDE (encrypted in the
// user_sessions table, managed by the session-manager Edge Function). The
// client holds ONLY a browser HttpOnly cookie (__Host-rayyan_session) with an
// opaque session ID. The access token returned by the session-manager is
// held in RAM ONLY (this module's variable) and is never persisted — no
// localStorage, sessionStorage, IndexedDB, SecureStorage, or Capacitor
// Preferences. It is cleared on logout and lost when the app closes.
// The Supabase client (see ./supabase.ts) reads this RAM token through
// getAccessToken() and sends it as the Authorization Bearer header, so data
// queries run as the logged-in user. No token is ever written to a log.
// ---------------------------------------------------------------------------

// Same-site Backend Gateway (Cloudflare Worker) — Preview ONLY.
// All Edge Function calls go through the Worker so the session cookie is
// first-party. No direct supabase.co fallback (fail-closed, Plan F5).
export const WORKER_URL =
  "https://rayyan-ai-worker-preview.mahbubhasanshuvo6.workers.dev";
const SESSION_MANAGER_URL = `${WORKER_URL}/functions/v1/session-manager`;

export type SessionUser = {
  id: string;
  email: string | null;
};

// The Supabase refresh token lives server-side only (in the session-manager
// Edge Function) and is NEVER sent to the client. The SDK's setSession()
// requires a refresh_token string, so callers pass this placeholder. It is
// NEVER used to refresh: autoRefreshToken is false, and the app renews the
// access token via refreshSession() instead. Do NOT call
// supabase.auth.refreshSession() with this value.
export const REFRESH_TOKEN_PLACEHOLDER = "backend-managed";

// RAM-only state. Never persisted. Never logged.
let accessToken: string | null = null;
let currentUser: SessionUser | null = null;

type SessionManagerData = {
  user?: SessionUser;
  expires_at?: string;
  access_token?: string;
  expires_in?: number;
  ok?: boolean;
  error?: string;
};

/**
 * Call the session-manager Edge Function. Every call uses
 * credentials: "include" so the browser sends the __Host-rayyan_session
 * cookie, and the X-Rayyan-Session header the function requires.
 * NOTE: no `apikey` header is sent. The function runs with verify_jwt=false
 * and never reads or validates an apikey (proven live: a login request
 * without it reaches auth and returns 401 for bad credentials). Sending it
 * broke login in browsers: the fetch is a CORS-preflighted request, and the
 * function's Access-Control-Allow-Headers lists only Content-Type and
 * X-Rayyan-Session, so the preflight failed, fetch() threw, and login showed
 * "সার্ভারের সঙ্গে সংযোগ করা যায়নি" — while script tests (no preflight)
 * passed. (The browser sets the Origin header automatically for POST
 * requests — Origin is a forbidden header, so the entry below is ignored by
 * the browser and the real page origin is sent instead; the Edge Function
 * validates it.)
 */
async function callSessionManager(
  action: "login" | "refresh" | "logout",
  body: Record<string, unknown>,
): Promise<{ status: number; ok: boolean; data: SessionManagerData }> {
  let res: Response;
  try {
    res = await fetch(SESSION_MANAGER_URL, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        "X-Rayyan-Session": "1",
        ...(typeof window !== "undefined"
          ? { Origin: window.location.origin }
          : {}),
      },
      body: JSON.stringify({ action, ...body }),
    });
  } catch {
    throw new Error(
      "সার্ভারের সঙ্গে সংযোগ করা যায়নি। ইন্টারনেট দেখে আবার চেষ্টা করুন।",
    );
  }
  let data: SessionManagerData = {};
  try {
    data = (await res.json()) as SessionManagerData;
  } catch {
    data = {};
  }
  return { status: res.status, ok: res.ok, data };
}

/** The RAM access token, or null when not logged in. */
export function getAccessToken(): string | null {
  return accessToken;
}

/** The logged-in user (from the last successful login/refresh), or null. */
export function getCurrentUser(): SessionUser | null {
  return currentUser;
}

/** Clear the RAM session (token + user). Used on logout and on 401. */
export function clearSession(): void {
  accessToken = null;
  currentUser = null;
}

/**
 * Log in with email + password. Calls session-manager login (which sets the
 * __Host-rayyan_session cookie; the response carries NO token), then calls
 * refreshSession() to get the access token into RAM.
 * Returns { user, expires_at } or throws a Bengali error message.
 */
export async function login(
  email: string,
  password: string,
): Promise<{ user: SessionUser; expires_at: string }> {
  const { status, data } = await callSessionManager("login", { email, password });
  if (status !== 200 || !data.user) {
    throw new Error(
      data.error ??
        (status === 401
          ? "ইমেইল বা পাসওয়ার্ড ভুল। আবার চেষ্টা করুন।"
          : "লগইন করা যায়নি। পরে আবার চেষ্টা করুন।"),
    );
  }
  const session = await refreshSession();
  if (!session) {
    throw new Error("লগইন হয়েছে, কিন্তু সেশন তৈরি করা যায়নি। আবার চেষ্টা করুন।");
  }
  return { user: data.user, expires_at: data.expires_at ?? "" };
}

/**
 * Restore / renew the session from the cookie. On 200, stores the access
 * token in RAM and returns { access_token, expires_in, user }. On 401 (not logged in,
 * expired, idle-timed-out, or revoked) clears the RAM token and returns null.
 * Other errors throw a Bengali error message.
 */
export async function refreshSession(): Promise<{
  access_token: string;
  expires_in: number;
  user: SessionUser;
} | null> {
  const { status, data } = await callSessionManager("refresh", {});
  if (status === 401) {
    clearSession();
    return null;
  }
  if (status !== 200 || !data.access_token || !data.user) {
    throw new Error(data.error ?? "সেশন নবায়ন করা যায়নি। পরে আবার চেষ্টা করুন।");
  }
  accessToken = data.access_token;
  currentUser = data.user;
  return { access_token: data.access_token, expires_in: data.expires_in ?? 3600, user: data.user };
}

/**
 * Log out. Calls session-manager logout (revokes the server session and
 * clears the cookie), then clears the RAM token. The RAM token is cleared
 * even if the server call fails, so the user is logged out on this device.
 */
export async function logout(): Promise<void> {
  try {
    await callSessionManager("logout", {});
  } catch {
    // The server-side revoke may have failed (e.g. no network); the local
    // session is still cleared so this device is logged out.
  } finally {
    clearSession();
  }
}
