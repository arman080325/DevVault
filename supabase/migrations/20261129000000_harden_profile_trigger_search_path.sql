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
-- - Continuous trigger attachment: Preserves on_auth_user_created without detachment.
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

-- 2. Continuous Trigger Attachment
-- Note: In PostgreSQL, CREATE OR REPLACE FUNCTION updates the function body, settings,
-- and attributes in-place while preserving the function's OID. The existing trigger
-- (on_auth_user_created on auth.users) remains continuously attached and immediately
-- uses the hardened function definition without requiring detachment.
-- We avoid DROP TRIGGER to prevent race condition windows during concurrent user signups
-- and to avoid unnecessary DDL operations on the managed auth.users table.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'on_auth_user_created'
  ) THEN
    CREATE TRIGGER on_auth_user_created
      AFTER INSERT ON auth.users
      FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
  END IF;
END $$;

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
