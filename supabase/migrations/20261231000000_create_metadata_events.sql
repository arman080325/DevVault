-- Link lookup counts for the admin console.
--   - public.metadata_events: one row per lookup, with no link, title or account
--   - public.prune_admin_telemetry: now also deletes old lookups
--
-- Security model (same as the other telemetry tables):
--   - RLS enabled with NO policies, and every privilege revoked from PUBLIC, anon, authenticated.
--   - Written and read only by the server through service_role.

CREATE TABLE IF NOT EXISTS public.metadata_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text CHECK (provider IN ('github', 'youtube', 'instagram', 'website')),
  outcome text NOT NULL CHECK (outcome IN ('found', 'empty', 'failed', 'refused', 'limited')),
  error_code text CHECK (error_code ~ '^[A-Z_]{1,40}$'),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  from_cache boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_metadata_events_created_at
  ON public.metadata_events (created_at DESC);

ALTER TABLE public.metadata_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.metadata_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.metadata_events TO service_role;

CREATE OR REPLACE FUNCTION public.prune_admin_telemetry(p_keep_days integer DEFAULT 90)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_cutoff timestamptz;
  v_email_deleted integer := 0;
  v_vitals_deleted integer := 0;
  v_checks_deleted integer := 0;
  v_lookups_deleted integer := 0;
BEGIN
  IF p_keep_days IS NULL OR p_keep_days < 7 OR p_keep_days > 365 THEN
    RAISE EXCEPTION 'p_keep_days must be between 7 and 365'
      USING ERRCODE = '22023';
  END IF;

  v_cutoff := pg_catalog.now() - pg_catalog.make_interval(days => p_keep_days);

  DELETE FROM public.email_events WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_email_deleted = ROW_COUNT;

  DELETE FROM public.page_vitals WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_vitals_deleted = ROW_COUNT;

  DELETE FROM public.service_checks WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_checks_deleted = ROW_COUNT;

  DELETE FROM public.metadata_events WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_lookups_deleted = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object(
    'keepDays', p_keep_days,
    'emailEventsDeleted', v_email_deleted,
    'pageVitalsDeleted', v_vitals_deleted,
    'serviceChecksDeleted', v_checks_deleted,
    'metadataEventsDeleted', v_lookups_deleted
  );
END;
$$;

REVOKE ALL ON FUNCTION public.prune_admin_telemetry(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_admin_telemetry(integer) TO service_role;
