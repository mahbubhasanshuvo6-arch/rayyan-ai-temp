import { useEffect, useState, useCallback, useRef } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import {
  refreshSession,
  logout as sessionLogout,
  REFRESH_TOKEN_PLACEHOLDER,
} from "./session";
import type { AdminRole } from "./types";

export interface AuthState {
  session: Session | null;
  isAdmin: boolean;
  adminRole: AdminRole | null;
  loading: boolean;
  signOut: () => Promise<void>;
}

// Renew the access token this many seconds before it expires, while the app
// is open, so a long session does not break after 1 hour.
const RENEW_BEFORE_EXPIRY_SECONDS = 120;

export function useAuth(): AuthState {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const renewTimer = useRef<number | null>(null);

  const clearRenewTimer = useCallback(() => {
    if (renewTimer.current !== null) {
      window.clearTimeout(renewTimer.current);
      renewTimer.current = null;
    }
  }, []);

  // Restore the session from the backend-managed session (cookie) and put
  // the access token into the SDK session (RAM only, via the in-memory
  // storage adapter). The SDK session is what the rest of the app reads
  // (getSession / onAuthStateChange), so populating it keeps useAuth,
  // isAdmin, and the data queries working with RLS (auth.uid()).
  const restoreSession = useCallback(async () => {
    try {
      const result = await refreshSession();
      if (!result) {
        setSession(null);
        return;
      }
      const { data, error } = await supabase.auth.setSession({
        access_token: result.access_token,
        refresh_token: REFRESH_TOKEN_PLACEHOLDER,
      });
      if (error || !data.session) {
        setSession(null);
        return;
      }
      setSession(data.session);
      // Schedule renewal before the access token expires.
      clearRenewTimer();
      const delayMs = Math.max(
        60_000,
        (result.expires_in - RENEW_BEFORE_EXPIRY_SECONDS) * 1000,
      );
      renewTimer.current = window.setTimeout(() => {
        void restoreSession();
      }, delayMs);
    } catch {
      setSession(null);
    }
  }, [clearRenewTimer]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await restoreSession();
      if (!cancelled) setLoading(false);
    })();

    const { data: sub } = supabase.auth.onAuthStateChange((_event, sess) => {
      setSession(sess);
    });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
      clearRenewTimer();
    };
  }, [restoreSession, clearRenewTimer]);

  const signOut = useCallback(async () => {
    try {
      // Revoke the server-side session first (cookie + DB row).
      await sessionLogout();
    } catch {
      // Continue with local sign-out even if the server call fails.
    }
    await supabase.auth.signOut();
    clearRenewTimer();
    setSession(null);
  }, [clearRenewTimer]);

  const isAdmin =
    !!session &&
    (session.user.app_metadata?.is_admin as boolean) === true;

  const adminRole = session
    ? (session.user.app_metadata?.admin_role as AdminRole) ?? null
    : null;

  return { session, isAdmin, adminRole, loading, signOut };
}
