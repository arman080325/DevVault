-- ============================================================================
-- DevVault Migration: 20261129000000_harden_profile_trigger_search_path.sql
-- Phase: 06 — Backend Integrity & Reliability
-- Workstream: 06A — Migration Security Corrections & Remote Readiness
--
-- TARGET FINDINGS RESOLVED:
-- Finding 3: Harden handle_new_user() trigger function search_path
--
-- SECURITY & DESIGN PRINCIPLES:
-- - Mode: SECURITY DEFINER (required to write to public.profiles upon auth.users signup).
-- - Search Path: Explicitly hardened to empty search_path (SET search_path = '')
--   to prevent search path hijacking and privilege escalation in SECURITY DEFINER context.
-- - Fully qualified schema references: public.profiles, pg_catalog.split_part,
--   pg_catalog.timezone, pg_catalog.now.
-- - Preserves exact metadata mapping: full_name, avatar_url, role_title, and email-prefix fallback.
-- - Trigger deduplication: DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
-- - Forward-only non-destructive migration.
-- ============================================================================

-- 1. Replace handle_new_user with hardened search_path and schema-qualified references
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, email, avatar_url, role_title)
  VALUES (
    NEW.id,
    COALESCE(
      NEW.raw_user_meta_data->>'full_name',
      NEW.raw_user_meta_data->>'name',
      pg_catalog.split_part(NEW.email, '@', 1)
    ),
    NEW.email,
    NEW.raw_user_meta_data->>'avatar_url',
    COALESCE(NEW.raw_user_meta_data->>'role_title', 'Personal vault')
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    updated_at = pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now());
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.handle_new_user() IS
  'Securely provisions user profile upon auth.users creation with hardened search_path.';

-- 2. Ensure trigger on auth.users remains attached without duplicates
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ============================================================================
-- VERIFICATION QUERIES
-- ============================================================================
-- 1. Verify function security definition and search_path:
--    SELECT proname, prosecdef, proconfig
--    FROM pg_proc
--    WHERE proname = 'handle_new_user';
--
-- 2. Verify single trigger on auth.users:
--    SELECT tgname, relname
--    FROM pg_trigger t
--    JOIN pg_class c ON c.oid = t.tgrelid
--    WHERE tgname = 'on_auth_user_created';
-- ============================================================================
