-- Rayyan AI Preview: restrict privileged SECURITY DEFINER RPCs
-- Target: Preview project yykeusyzjmdguimyztkj only.
-- Applied on 2026-12-03 as migration preview_restrict_security_definer_rpcs_20261203.
-- These five functions are called by trusted Edge Functions with service_role.
-- Do not grant them to browser roles: callers could spoof another user's UUID.
-- is_admin() is intentionally retained for authenticated RLS/admin UI checks.
-- user_sessions is intentionally fail-closed: RLS enabled, no policies,
-- and no anon/authenticated table privileges; session-manager uses service_role.

BEGIN;

REVOKE EXECUTE ON FUNCTION public.agent_commit_memory(uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_commit_memory(uuid, uuid, uuid, text)
  TO service_role;

REVOKE EXECUTE ON FUNCTION public.agent_consume_quota(uuid, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_consume_quota(uuid, text, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION public.agent_decide_approval(uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_decide_approval(uuid, uuid, boolean)
  TO service_role;

REVOKE EXECUTE ON FUNCTION public.check_quota(uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_quota(uuid, integer)
  TO service_role;

REVOKE EXECUTE ON FUNCTION public.log_api_usage(uuid, text, text, text, integer, integer, integer, numeric, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_api_usage(uuid, text, text, text, integer, integer, integer, numeric, text, text, text)
  TO service_role;

COMMIT;
