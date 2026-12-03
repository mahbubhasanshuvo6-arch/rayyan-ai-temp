-- EMERGENCY ROLLBACK ONLY — intentionally restores the insecure pre-hardening ACL.
-- Target: yykeusyzjmdguimyztkj only.
-- This re-enables broad app_settings writes for anon/authenticated and admin-level
-- system_settings writes. Do not run unless reverting is explicitly approved.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.app_settings') IS NULL
     OR to_regclass('public.system_settings') IS NULL THEN
    RAISE EXCEPTION 'Rollback preflight failed: expected settings tables are missing';
  END IF;
END
$preflight$;

DROP POLICY IF EXISTS settings_super_admin_write ON public.system_settings;
DROP POLICY IF EXISTS settings_admin_write ON public.system_settings;
CREATE POLICY settings_admin_write
  ON public.system_settings
  FOR ALL
  TO PUBLIC
  USING (is_admin())
  WITH CHECK (is_admin());

GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
  ON TABLE public.app_settings TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
  ON TABLE public.system_settings TO authenticated;

COMMIT;
