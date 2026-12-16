-- ============================================================================
-- DevVault Migration: 20261217010000_create_beta_testers.sql
-- Phase: Beta Testing & Admin Console — Phase 2 (Beta Access Foundation)
--
-- PURPOSE:
--   Create `public.beta_testers` to manage invited beta testers separately from
--   ordinary DevVault users. Ordinary users continue using DevVault normally;
--   only invited/active testers receive beta-specific capabilities.
--
-- LIFECYCLE & SECURITY MODEL:
--   - `status`: 'invited' -> 'active' (upon verified account association) or 'revoked'.
--   - `normalized_email` is generated as `lower(trim(email))` with a UNIQUE
--     constraint to prevent duplicate invitations across casing/whitespace.
--   - RLS enabled with zero `anon` or `authenticated` policies.
--   - Direct SELECT, INSERT, UPDATE, and DELETE privileges are explicitly
--     revoked from PUBLIC, `anon`, and `authenticated` so admin `notes`,
--     `invited_by`, and invitation records remain strictly server-side
--     (`service_role` only via authenticated `/api/beta/status` and `/api/admin/*`).
--   - Revoked invitations (`status = 'revoked'`) are never auto-reactivated.
--
-- REVERSIBILITY:
--   - Schema is reversible via:
--       DROP TABLE IF EXISTS public.beta_testers;
--   - Dropping the table removes all beta invitation and activation records.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.beta_testers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL CHECK (length(trim(email)) > 0),
  normalized_email TEXT GENERATED ALWAYS AS (lower(trim(email))) STORED UNIQUE,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'revoked')),
  notes TEXT,
  invited_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_beta_testers_user_id
  ON public.beta_testers (user_id);

CREATE INDEX IF NOT EXISTS idx_beta_testers_status
  ON public.beta_testers (status);

ALTER TABLE public.beta_testers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.beta_testers FROM PUBLIC;
REVOKE ALL ON TABLE public.beta_testers FROM anon;
REVOKE ALL ON TABLE public.beta_testers FROM authenticated;
GRANT ALL ON TABLE public.beta_testers TO service_role;

DROP POLICY IF EXISTS "Users can view their own beta invitation" ON public.beta_testers;
