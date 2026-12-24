-- ============================================================================
-- DevVault Migration: 20261223010000_create_admin_operations.sql
-- Phase: Admin Console — Phase 4.6 (Operations & Concurrency Hardening)
--
-- PURPOSE:
--   1. Atomic `revoke_admin_role_safe()` RPC using an advisory transaction lock
--      so concurrent admin revocations cannot remove the last administrator.
--   2. Server-only operational tables: `announcements`, `feature_flags`,
--      `incidents`, `incident_updates`, `release_checks`, `app_settings`.
--
-- EXECUTION ORDER:
--   Run AFTER `20261223000000_create_admin_console_foundation.sql`.
--
-- SECURITY MODEL:
--   - RLS enabled on all new tables; zero `anon`/`authenticated` policies.
--   - All privileges revoked from PUBLIC, `anon`, and `authenticated`.
--   - Granted strictly to `service_role`.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.revoke_admin_role_safe(
  p_target_user_id UUID,
  p_actor_id UUID
)
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin_count INTEGER;
BEGIN
  IF p_target_user_id IS NULL OR p_actor_id IS NULL THEN
    RETURN 'INVALID_INPUT';
  END IF;

  IF p_target_user_id = p_actor_id THEN
    RETURN 'SELF_REVOKE_DENIED';
  END IF;

  PERFORM pg_advisory_xact_lock(71042026);

  SELECT COUNT(*) INTO v_admin_count
  FROM public.user_roles
  WHERE role = 'admin';

  IF v_admin_count <= 1 THEN
    RETURN 'LAST_ADMIN_PROTECTED';
  END IF;

  DELETE FROM public.user_roles
  WHERE user_id = p_target_user_id
    AND role = 'admin';

  IF NOT FOUND THEN
    RETURN 'NOT_FOUND';
  END IF;

  RETURN 'OK';
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_admin_role_safe(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.revoke_admin_role_safe(UUID, UUID) FROM anon;
REVOKE ALL ON FUNCTION public.revoke_admin_role_safe(UUID, UUID) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_admin_role_safe(UUID, UUID) TO service_role;

CREATE TABLE IF NOT EXISTS public.announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 60),
  body TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 240),
  kind TEXT NOT NULL CHECK (kind IN ('update', 'issue')),
  audience TEXT NOT NULL CHECK (audience IN ('beta', 'everyone')),
  state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'live', 'ended')),
  published_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ended_at IS NULL OR published_at IS NULL OR ended_at >= published_at)
);

CREATE INDEX IF NOT EXISTS idx_announcements_state_created
  ON public.announcements (state, created_at DESC);

CREATE TABLE IF NOT EXISTS public.feature_flags (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) BETWEEN 1 AND 64 AND id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  enabled BOOLEAN NOT NULL DEFAULT false,
  percent INTEGER NOT NULL DEFAULT 0 CHECK (percent BETWEEN 0 AND 100),
  audience TEXT NOT NULL DEFAULT 'admins' CHECK (audience IN ('admins', 'beta', 'everyone')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.incidents (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  impact TEXT NOT NULL CHECK (length(trim(impact)) BETWEEN 1 AND 400),
  severity INTEGER NOT NULL CHECK (severity BETWEEN 1 AND 3),
  phase TEXT NOT NULL DEFAULT 'detected' CHECK (phase IN ('detected', 'contained', 'fixed', 'reviewed')),
  lead_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_incidents_phase_started
  ON public.incidents (phase, started_at DESC);

CREATE TABLE IF NOT EXISTS public.incident_updates (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  incident_id BIGINT NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  author_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  body TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_incident_updates_incident_created
  ON public.incident_updates (incident_id, created_at ASC);

CREATE TABLE IF NOT EXISTS public.release_checks (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) BETWEEN 1 AND 64),
  state TEXT NOT NULL DEFAULT 'todo' CHECK (state IN ('todo', 'pass', 'fail')),
  checked_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  checked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.app_settings (
  key TEXT PRIMARY KEY CHECK (length(trim(key)) BETWEEN 1 AND 64),
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'announcements',
    'feature_flags',
    'incidents',
    'incident_updates',
    'release_checks',
    'app_settings'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
END;
$$;

GRANT USAGE, SELECT ON SEQUENCE public.incidents_id_seq TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.incident_updates_id_seq TO service_role;
