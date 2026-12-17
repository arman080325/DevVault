-- ============================================================================
-- DevVault Migration: 20261217000000_create_user_roles.sql
-- Phase: Beta Testing & Admin Console — Phase 2 (Authorization Foundation)
--
-- PURPOSE:
--   Create a dedicated, server-managed `public.user_roles` table for
--   administrator authorization. Keeps `profiles.role_title` purely cosmetic.
--
-- SECURITY MODEL:
--   - RLS enabled.
--   - Authenticated users may SELECT only their own row (`auth.uid() = user_id`).
--   - Zero INSERT, UPDATE, or DELETE policies for `anon` or `authenticated`.
--   - Privileges to INSERT/UPDATE/DELETE are explicitly revoked from `anon` and
--     `authenticated`; only `service_role` / database owner may manage roles.
--
-- REVERSIBILITY:
--   - Forward-only in production, but schema is cleanly reversible via:
--       DROP TABLE IF EXISTS public.user_roles;
--   - Dropping the table immediately revokes all database-backed admin grants.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.user_roles (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin')),
  granted_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_roles FROM PUBLIC;
REVOKE ALL ON TABLE public.user_roles FROM anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.user_roles FROM authenticated;
GRANT SELECT ON TABLE public.user_roles TO authenticated;
GRANT ALL ON TABLE public.user_roles TO service_role;

DROP POLICY IF EXISTS "Users can view their own role" ON public.user_roles;
CREATE POLICY "Users can view their own role"
  ON public.user_roles FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);
