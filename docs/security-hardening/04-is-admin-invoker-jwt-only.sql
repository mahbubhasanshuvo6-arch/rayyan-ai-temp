-- Rayyan AI Preview: remove SECURITY DEFINER from is_admin()
-- Target: Preview project yykeusyzjmdguimyztkj only.
-- Applied on 2026-12-03 as migration preview_is_admin_invoker_jwt_only_20261203.
-- Verified before change: zero profiles.role='admin' rows; one user has
-- server-controlled app_metadata.is_admin=true. No role or user data changed.
-- This boolean helper remains callable by authenticated for RLS policies/UI.

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    (auth.jwt() -> 'app_metadata' ->> 'is_admin')::boolean,
    false
  );
$function$;

REVOKE EXECUTE ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;
