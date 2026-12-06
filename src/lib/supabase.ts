import { createClient } from "@supabase/supabase-js";
import type { SupportedStorage } from "@supabase/supabase-js";
import { getAccessToken, WORKER_URL } from "./session";

const url = import.meta.env.VITE_SUPABASE_URL as string;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

// ---------------------------------------------------------------------------
// RAM-only storage adapter for the Supabase Auth client.
// The Supabase Auth Token must NEVER be persisted on the phone — not in
// localStorage, sessionStorage, IndexedDB, SecureStorage, KeyStore, SQLite,
// or Capacitor Preferences. The backend session-manager Edge Function holds
// the refresh token server-side (encrypted in the user_sessions table); the
// client only holds a browser HttpOnly cookie with an opaque session ID, and
// the access token lives in RAM only (see ./session.ts). This adapter backs
// the SDK's storage interface with a plain in-memory Map, so anything the SDK
// tries to store stays in RAM and is gone when the app closes.
// ---------------------------------------------------------------------------
const createMemoryStorage = (): SupportedStorage => {
  const store = new Map<string, string>();
  return {
    getItem: async (key: string): Promise<string | null> =>
      store.get(key) ?? null,
    setItem: async (key: string, value: string): Promise<void> => {
      store.set(key, value);
    },
    removeItem: async (key: string): Promise<void> => {
      store.delete(key);
    },
  };
};

const memoryStorage = createMemoryStorage();

// The native fetch, captured once so the custom fetch below never recurses
// into itself (the Supabase client calls the custom fetch; the custom fetch
// must call the real underlying fetch).
const nativeFetch = globalThis.fetch.bind(globalThis);

// ---------------------------------------------------------------------------
// Custom fetch: inject the RAM access token into Supabase requests.
// The access token comes from the backend session-manager (via ./session.ts)
// and is held in RAM only. The Supabase client's own auth state is empty
// (persistSession is false), so without this the client would send the anon
// key as the Bearer token and RLS would see an anonymous user. When a RAM
// token is set, it is sent as the Authorization Bearer header instead, so
// data queries run as the logged-in user. When no token is set, the request
// is passed through unchanged (the client sends the anon key as usual).
// The token is only attached to requests aimed at this Supabase project, and
// an Authorization header already set by the caller is never overwritten
// without a token present. No key or token is hardcoded here.
// ---------------------------------------------------------------------------
const sessionFetch: typeof fetch = async (input, init) => {
  const token = getAccessToken();
  if (!token) return nativeFetch(input, init);
  const requestUrl =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  if (!requestUrl.startsWith(url)) return nativeFetch(input, init);
  const headers = new Headers(
    init?.headers ??
      (typeof input !== "string" && !(input instanceof URL)
        ? input.headers
        : undefined),
  );
  headers.set("Authorization", `Bearer ${token}`);
  if (typeof input === "string" || input instanceof URL) {
    return nativeFetch(input, { ...init, headers });
  }
  return nativeFetch(new Request(input, { headers }));
};

export const supabase = createClient(url, anonKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
    flowType: "pkce",
    storage: memoryStorage,
  },
  global: {
    fetch: sessionFetch,
  },
});

// Recovery uses a separate RAM-only implicit-flow client. Gmail may open
// the email link in a fresh browser tab where a RAM-only PKCE verifier is gone.
export const recoverySupabase = createClient(url, anonKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
    flowType: "implicit",
    storage: createMemoryStorage(),
  },
});

export const EDGE_URL = `${WORKER_URL}/functions/v1`;

// Capture whether the page loaded with a recovery/OAuth callback in the URL.
// This MUST be evaluated synchronously at module load time, BEFORE the
// Supabase client's async _initialize() runs. During _initialize(), the SDK
// detects the PKCE ?code=XXXX parameter, exchanges it for a session, and then
// DELETES the code from the URL via window.history.replaceState. By the time
// React finishes waiting for auth.loading and checks the URL, the code is
// gone. So we snapshot the flag now and export it as a mutable value that can
// be cleared once the recovery flow is consumed.
let _recoveryCallbackAtLoad = (() => {
  if (typeof window === "undefined") return false;
  const queryParams = new URLSearchParams(window.location.search);
  if (queryParams.get("code")) return true;
  if (queryParams.get("error")) return true;
  const hash = window.location.hash.startsWith("#")
    ? window.location.hash.slice(1)
    : window.location.hash;
  // Skip hash-router fragments (#/admin, #/chat) — those are app routes.
  if (hash.startsWith("/")) return false;
  const hashParams = new URLSearchParams(hash);
  if (hashParams.get("type") === "recovery") return true;
  if (hashParams.get("error")) return true;
  if (hashParams.get("access_token")) return true;
  return false;
})();

export function isRecoveryCallback(): boolean {
  return _recoveryCallbackAtLoad;
}

export function clearRecoveryCallback(): void {
  _recoveryCallbackAtLoad = false;
}
