-- Rayyan AI Preview: admin settings hardening
-- Target: yykeusyzjmdguimyztkj only
-- PostgreSQL 17.12 baseline inspected 2026-12-03.
-- This file is a reviewed SQL artifact. Do not run against Main/Production.
-- No rows or tables are deleted or modified.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.app_settings') IS NULL
     OR to_regclass('public.system_settings') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: expected settings tables are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public'
      AND tablename='system_settings'
      AND policyname='settings_admin_write'
  ) THEN
    RAISE EXCEPTION 'Preflight failed: expected settings_admin_write policy is missing; inspect schema drift';
  END IF;
END
$preflight$;

-- Remove direct table mutation privileges from client roles.
-- app_settings remains publicly readable because the app uses it for display/config.
REVOKE ALL PRIVILEGES ON TABLE public.app_settings
  FROM PUBLIC, anon, authenticated;
REVOKE MAINTAIN ON TABLE public.app_settings
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.app_settings TO anon, authenticated;

-- system_settings remains readable only to authenticated admins through its SELECT policy.
REVOKE ALL PRIVILEGES ON TABLE public.system_settings
  FROM PUBLIC, anon, authenticated;
REVOKE MAINTAIN ON TABLE public.system_settings
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.system_settings TO authenticated;
-- Grant row-level DML; the super_admin RLS policy is the authorization gate.
-- TRUNCATE, MAINTAIN, TRIGGER, REFERENCES remain revoked.
GRANT INSERT, UPDATE, DELETE ON TABLE public.system_settings TO authenticated;

-- Replace the broad PUBLIC/ALL write policy with a server-issued super_admin claim.
DROP POLICY IF EXISTS settings_admin_write ON public.system_settings;
DROP POLICY IF EXISTS settings_super_admin_write ON public.system_settings;
CREATE POLICY settings_super_admin_write
  ON public.system_settings
  FOR ALL
  TO authenticated
  USING (
    (SELECT auth.jwt() -> 'app_metadata' ->> 'is_admin') = 'true'
    AND (SELECT auth.jwt() -> 'app_metadata' ->> 'admin_role') = 'super_admin'
  )
  WITH CHECK (
    (SELECT auth.jwt() -> 'app_metadata' ->> 'is_admin') = 'true'
    AND (SELECT auth.jwt() -> 'app_metadata' ->> 'admin_role') = 'super_admin'
  );

COMMIT;
