-- ============================================================================
-- DevVault Migration: 20261217020000_create_beta_feedback_schema.sql
-- Phase: Beta Testing & Admin Console — Phase 3.1 (Feedback Database Foundation)
--
-- PURPOSE:
--   Create `public.beta_feedback` and `public.beta_feedback_attachments` to
--   support in-app beta feedback/bug reporting, safe client diagnostics,
--   private screenshot metadata, idempotent submission, and future Admin
--   Console triage and analytics.
--
-- SECURITY MODEL:
--   - RLS enabled on both tables with zero `anon` or `authenticated` policies.
--   - Direct SELECT, INSERT, UPDATE, and DELETE privileges are explicitly
--     revoked from PUBLIC, `anon`, and `authenticated` (`service_role` only).
--   - Prevents clients from forging `status`, `beta_tester_id`, `admin_notes`,
--     or reading internal triage metadata directly via PostgREST.
--   - All user/admin access flows through server-side API routes.
--
-- CONCURRENCY SAFETY:
--   - `enforce_beta_feedback_attachment_limit()` locks the parent
--     `public.beta_feedback` row `FOR UPDATE` before checking `COUNT(*) < 3`,
--     serializing concurrent attachment inserts and verifying matching ownership.
--
-- REVERSIBILITY:
--   - Reversible via:
--       DROP TABLE IF EXISTS public.beta_feedback_attachments;
--       DROP FUNCTION IF EXISTS public.enforce_beta_feedback_attachment_limit();
--       DROP TABLE IF EXISTS public.beta_feedback;
-- ============================================================================

-- 1. Feedback Reports Table
CREATE TABLE IF NOT EXISTS public.beta_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  beta_tester_id UUID REFERENCES public.beta_testers(id) ON DELETE SET NULL,
  category TEXT NOT NULL CHECK (category IN ('bug', 'ux', 'feature', 'performance', 'other')),
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 160),
  description TEXT NOT NULL CHECK (length(trim(description)) BETWEEN 10 AND 4000),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'triaged', 'in_progress', 'resolved', 'wont_fix')),

  -- Safe diagnostics (sanitized server-side; never stores cookies/JWTs/notes)
  app_version TEXT CHECK (app_version IS NULL OR length(app_version) <= 64),
  route_context TEXT CHECK (route_context IS NULL OR length(route_context) <= 120),
  viewport TEXT CHECK (viewport IS NULL OR length(viewport) <= 64),
  browser_info TEXT CHECK (browser_info IS NULL OR length(browser_info) <= 240),
  is_online BOOLEAN,
  sync_status TEXT CHECK (sync_status IS NULL OR sync_status IN ('synced', 'local', 'syncing', 'error', 'offline')),

  -- Future Admin Console triage & audit metadata
  admin_notes TEXT,
  triaged_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  triaged_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,

  -- Idempotency & timestamps
  idempotency_key UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_beta_feedback_user_created
  ON public.beta_feedback (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_beta_feedback_status_severity_created
  ON public.beta_feedback (status, severity, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_beta_feedback_category_created
  ON public.beta_feedback (category, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_beta_feedback_tester_created
  ON public.beta_feedback (beta_tester_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_beta_feedback_user_idempotency
  ON public.beta_feedback (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DROP TRIGGER IF EXISTS on_beta_feedback_updated_at ON public.beta_feedback;
CREATE TRIGGER on_beta_feedback_updated_at
  BEFORE UPDATE ON public.beta_feedback
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.beta_feedback ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.beta_feedback FROM PUBLIC;
REVOKE ALL ON TABLE public.beta_feedback FROM anon;
REVOKE ALL ON TABLE public.beta_feedback FROM authenticated;
GRANT ALL ON TABLE public.beta_feedback TO service_role;


-- 2. Feedback Screenshot Attachments Metadata Table
CREATE TABLE IF NOT EXISTS public.beta_feedback_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  feedback_id UUID NOT NULL REFERENCES public.beta_feedback(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  storage_path TEXT NOT NULL UNIQUE CHECK (length(trim(storage_path)) > 0),
  file_name TEXT NOT NULL CHECK (length(trim(file_name)) BETWEEN 1 AND 255),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_beta_feedback_attachments_feedback_created
  ON public.beta_feedback_attachments (feedback_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_beta_feedback_attachments_user_created
  ON public.beta_feedback_attachments (user_id, created_at DESC);

ALTER TABLE public.beta_feedback_attachments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.beta_feedback_attachments FROM PUBLIC;
REVOKE ALL ON TABLE public.beta_feedback_attachments FROM anon;
REVOKE ALL ON TABLE public.beta_feedback_attachments FROM authenticated;
GRANT ALL ON TABLE public.beta_feedback_attachments TO service_role;


-- 3. Concurrency-Safe Max 3 Attachments Trigger (Parent Row Locking)
CREATE OR REPLACE FUNCTION public.enforce_beta_feedback_attachment_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_parent_user_id UUID;
  v_existing_count INTEGER;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.feedback_id IS NOT DISTINCT FROM OLD.feedback_id
     AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
    RETURN NEW;
  END IF;

  -- Serialize concurrent attachment inserts/moves against the parent feedback row
  SELECT user_id
  INTO v_parent_user_id
  FROM public.beta_feedback
  WHERE id = NEW.feedback_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Feedback report % does not exist.', NEW.feedback_id
      USING ERRCODE = '23503';
  END IF;

  IF v_parent_user_id IS DISTINCT FROM NEW.user_id THEN
    RAISE EXCEPTION 'Attachment owner does not match feedback report owner.'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' OR NEW.feedback_id IS DISTINCT FROM OLD.feedback_id THEN
    SELECT COUNT(*)
    INTO v_existing_count
    FROM public.beta_feedback_attachments
    WHERE feedback_id = NEW.feedback_id
      AND id IS DISTINCT FROM NEW.id;

    IF v_existing_count >= 3 THEN
      RAISE EXCEPTION 'Maximum of 3 screenshot attachments allowed per feedback report.'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_beta_feedback_attachment_limit ON public.beta_feedback_attachments;
CREATE TRIGGER on_beta_feedback_attachment_limit
  BEFORE INSERT OR UPDATE OF feedback_id, user_id ON public.beta_feedback_attachments
  FOR EACH ROW EXECUTE FUNCTION public.enforce_beta_feedback_attachment_limit();

