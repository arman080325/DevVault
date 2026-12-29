-- Remediation migration:
--  1. Feedback status transition history table + trigger for accurate daily open_reports
--  2. Updated public.admin_history(integer) using transition history with honest coverage start
--  3. Atomic public.save_admin_plan_limits(...) committing app_settings + admin_audit_log together

CREATE TABLE IF NOT EXISTS public.beta_feedback_status_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  feedback_id uuid NOT NULL REFERENCES public.beta_feedback(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_beta_feedback_status_history_fb_changed
  ON public.beta_feedback_status_history (feedback_id, changed_at DESC, id DESC);

ALTER TABLE public.beta_feedback_status_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.beta_feedback_status_history FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.beta_feedback_status_history TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.beta_feedback_status_history_id_seq TO service_role;

DO $$
DECLARE
  v_coverage_ts timestamptz;
BEGIN
  LOCK TABLE public.beta_feedback IN SHARE MODE;

  INSERT INTO public.app_settings (key, value, updated_at)
  VALUES (
    'admin_feedback_history_coverage',
    pg_catalog.jsonb_build_object('startedAt', pg_catalog.now()),
    pg_catalog.now()
  )
  ON CONFLICT (key) DO NOTHING;

  SELECT NULLIF(s.value->>'startedAt', '')::timestamptz
  INTO v_coverage_ts
  FROM public.app_settings s
  WHERE s.key = 'admin_feedback_history_coverage';

  INSERT INTO public.beta_feedback_status_history (feedback_id, from_status, to_status, changed_at)
  SELECT f.id, NULL, f.status::text, COALESCE(v_coverage_ts, pg_catalog.now())
  FROM public.beta_feedback f
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.beta_feedback_status_history h
    WHERE h.feedback_id = f.id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.record_beta_feedback_status_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.beta_feedback_status_history (feedback_id, from_status, to_status, changed_at)
    VALUES (NEW.id, NULL, NEW.status::text, pg_catalog.now());
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.beta_feedback_status_history (feedback_id, from_status, to_status, changed_at)
    VALUES (NEW.id, OLD.status::text, NEW.status::text, pg_catalog.now());
    RETURN NEW;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.record_beta_feedback_status_transition() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_beta_feedback_status_history ON public.beta_feedback;
CREATE TRIGGER trg_beta_feedback_status_history
  AFTER INSERT OR UPDATE OF status ON public.beta_feedback
  FOR EACH ROW
  EXECUTE FUNCTION public.record_beta_feedback_status_transition();

CREATE OR REPLACE FUNCTION public.admin_history(p_days integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_today_utc date := (pg_catalog.timezone('UTC', pg_catalog.now()))::date;
  v_start_utc date;
  v_start_ts timestamptz;
  v_coverage_ts timestamptz;
  v_coverage_utc date;
  v_days_json jsonb;
  v_platforms_json jsonb;
  v_categories_json jsonb;
  v_events_json jsonb;
BEGIN
  IF p_days IS NULL OR p_days < 1 OR p_days > 90 THEN
    RAISE EXCEPTION 'p_days must be between 1 and 90'
      USING ERRCODE = '22023';
  END IF;

  v_start_utc := v_today_utc - (p_days - 1);
  v_start_ts := (v_start_utc::timestamp AT TIME ZONE 'UTC');

  SELECT NULLIF(s.value->>'startedAt', '')::timestamptz
  INTO v_coverage_ts
  FROM public.app_settings s
  WHERE s.key = 'admin_feedback_history_coverage';

  IF v_coverage_ts IS NOT NULL THEN
    v_coverage_utc := (pg_catalog.timezone('UTC', v_coverage_ts))::date;
  END IF;

  WITH day_series AS (
    SELECT pg_catalog.generate_series(
      v_start_utc::timestamp,
      v_today_utc::timestamp,
      interval '1 day'
    )::date AS day_utc
  ),
  res_daily AS (
    SELECT
      (pg_catalog.timezone('UTC', r.created_at))::date AS day_utc,
      pg_catalog.count(*)::integer AS links,
      pg_catalog.count(DISTINCT r.user_id)::integer AS active_savers
    FROM public.resources r
    WHERE r.created_at >= v_start_ts
    GROUP BY 1
  ),
  res_status_daily AS (
    SELECT
      (pg_catalog.timezone('UTC', r.created_at))::date AS day_utc,
      COALESCE(r.platform, 'WEBSITE') AS platform,
      COALESCE(r.category, 'General') AS category,
      COALESCE(r.status, 'To explore') AS status,
      pg_catalog.count(*)::integer AS cnt
    FROM public.resources r
    WHERE r.created_at >= v_start_ts
    GROUP BY 1, 2, 3, 4
  ),
  prof_daily AS (
    SELECT
      (pg_catalog.timezone('UTC', p.created_at))::date AS day_utc,
      pg_catalog.count(*)::integer AS joined
    FROM public.profiles p
    WHERE p.created_at >= v_start_ts
    GROUP BY 1
  ),
  fb_daily AS (
    SELECT
      (pg_catalog.timezone('UTC', f.created_at))::date AS day_utc,
      pg_catalog.count(*)::integer AS reports
    FROM public.beta_feedback f
    WHERE f.created_at >= v_start_ts
    GROUP BY 1
  ),
  open_fb_daily AS (
    SELECT
      ds.day_utc,
      pg_catalog.count(f.id) FILTER (
        WHERE (
          CASE
            WHEN v_coverage_utc IS NOT NULL AND ds.day_utc >= v_coverage_utc THEN
              COALESCE(
                (
                  SELECT h.to_status NOT IN ('resolved', 'wont_fix')
                  FROM public.beta_feedback_status_history h
                  WHERE h.feedback_id = f.id
                    AND (pg_catalog.timezone('UTC', h.changed_at))::date <= ds.day_utc
                  ORDER BY h.changed_at DESC, h.id DESC
                  LIMIT 1
                ),
                (
                  f.resolved_at IS NULL
                  OR (pg_catalog.timezone('UTC', f.resolved_at))::date > ds.day_utc
                )
              )
            ELSE
              (
                f.resolved_at IS NULL
                OR (pg_catalog.timezone('UTC', f.resolved_at))::date > ds.day_utc
              )
          END
        )
      )::integer AS open_reports
    FROM day_series ds
    LEFT JOIN public.beta_feedback f
      ON (pg_catalog.timezone('UTC', f.created_at))::date <= ds.day_utc
    GROUP BY ds.day_utc
  ),
  day_breakdown AS (
    SELECT
      rsd.day_utc,
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'platform', rsd.platform,
          'category', rsd.category,
          'status', rsd.status,
          'count', rsd.cnt
        )
        ORDER BY rsd.cnt DESC, rsd.platform, rsd.category, rsd.status
      ) AS slices
    FROM res_status_daily rsd
    GROUP BY rsd.day_utc
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'date', pg_catalog.to_char(ds.day_utc, 'YYYY-MM-DD'),
        'links', COALESCE(rd.links, 0),
        'activeSavers', COALESCE(rd.active_savers, 0),
        'joined', COALESCE(pd.joined, 0),
        'reports', COALESCE(fd.reports, 0),
        'openReports', COALESCE(ofd.open_reports, 0),
        'slices', COALESCE(db.slices, '[]'::jsonb)
      )
      ORDER BY ds.day_utc ASC
    ),
    '[]'::jsonb
  )
  INTO v_days_json
  FROM day_series ds
  LEFT JOIN res_daily rd ON rd.day_utc = ds.day_utc
  LEFT JOIN prof_daily pd ON pd.day_utc = ds.day_utc
  LEFT JOIN fb_daily fd ON fd.day_utc = ds.day_utc
  LEFT JOIN open_fb_daily ofd ON ofd.day_utc = ds.day_utc
  LEFT JOIN day_breakdown db ON db.day_utc = ds.day_utc;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('label', sub.platform, 'count', sub.cnt)
      ORDER BY sub.cnt DESC, sub.platform ASC
    ),
    '[]'::jsonb
  )
  INTO v_platforms_json
  FROM (
    SELECT
      COALESCE(r.platform, 'WEBSITE') AS platform,
      pg_catalog.count(*)::integer AS cnt
    FROM public.resources r
    WHERE r.created_at >= v_start_ts
    GROUP BY 1
    ORDER BY cnt DESC, 1 ASC
    LIMIT 24
  ) sub;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('label', sub.category, 'count', sub.cnt)
      ORDER BY sub.cnt DESC, sub.category ASC
    ),
    '[]'::jsonb
  )
  INTO v_categories_json
  FROM (
    SELECT
      COALESCE(r.category, 'General') AS category,
      pg_catalog.count(*)::integer AS cnt
    FROM public.resources r
    WHERE r.created_at >= v_start_ts
    GROUP BY 1
    ORDER BY cnt DESC, 1 ASC
    LIMIT 24
  ) sub;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(sub.ev ORDER BY sub.ev->>'date' ASC, (sub.ev->>'weight')::integer DESC, sub.ev->>'title' ASC),
    '[]'::jsonb
  )
  INTO v_events_json
  FROM (
    SELECT events_union.ev
    FROM (
      SELECT pg_catalog.jsonb_build_object(
        'date', pg_catalog.to_char((pg_catalog.timezone('UTC', a.published_at))::date, 'YYYY-MM-DD'),
        'kind', 'announcement',
        'title', a.title,
        'href', '/admin/operations',
        'weight', 1
      ) AS ev
      FROM public.announcements a
      WHERE a.state = 'live'
        AND a.published_at IS NOT NULL
        AND a.published_at >= v_start_ts
      UNION ALL
      SELECT pg_catalog.jsonb_build_object(
        'date', pg_catalog.to_char((pg_catalog.timezone('UTC', i.started_at))::date, 'YYYY-MM-DD'),
        'kind', 'incident',
        'title', 'SEV-' || i.severity::text || ': ' || i.title,
        'href', '/admin/operations',
        'weight', 3
      ) AS ev
      FROM public.incidents i
      WHERE i.started_at >= v_start_ts
    ) events_union
    ORDER BY (events_union.ev->>'weight')::integer DESC, events_union.ev->>'date' DESC, events_union.ev->>'title' ASC
    LIMIT 60
  ) sub;

  RETURN pg_catalog.jsonb_build_object(
    'rangeDays', p_days,
    'startDate', pg_catalog.to_char(v_start_utc, 'YYYY-MM-DD'),
    'endDate', pg_catalog.to_char(v_today_utc, 'YYYY-MM-DD'),
    'days', v_days_json,
    'platforms', v_platforms_json,
    'categories', v_categories_json,
    'events', v_events_json,
    'openReportsCoverageStart', CASE WHEN v_coverage_utc IS NOT NULL THEN pg_catalog.to_char(v_coverage_utc, 'YYYY-MM-DD') ELSE NULL END,
    'openReportsPartial', (v_coverage_utc IS NULL OR v_start_utc < v_coverage_utc)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_history(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_history(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.save_admin_plan_limits(
  p_actor_id uuid,
  p_actor_name text,
  p_quotas jsonb,
  p_expected_updated_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_saved_at timestamptz;
  v_quota_count integer;
BEGIN
  IF p_actor_id IS NULL OR p_quotas IS NULL OR pg_catalog.jsonb_typeof(p_quotas) <> 'array' THEN
    RAISE EXCEPTION 'Invalid plan limits arguments'
      USING ERRCODE = '22023';
  END IF;

  v_quota_count := pg_catalog.jsonb_array_length(p_quotas);
  IF v_quota_count < 1 THEN
    RAISE EXCEPTION 'At least one quota is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_expected_updated_at IS NULL THEN
    INSERT INTO public.app_settings (key, value, updated_at)
    VALUES ('admin_plan_limits', pg_catalog.jsonb_build_object('quotas', p_quotas), v_now)
    RETURNING updated_at INTO v_saved_at;
  ELSE
    UPDATE public.app_settings
    SET value = pg_catalog.jsonb_build_object('quotas', p_quotas),
        updated_at = v_now
    WHERE key = 'admin_plan_limits'
      AND updated_at = p_expected_updated_at
    RETURNING updated_at INTO v_saved_at;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'STALE_RECORD'
        USING ERRCODE = '40001';
    END IF;
  END IF;

  INSERT INTO public.admin_audit_log (actor_id, actor_name, area, action, target_id, metadata)
  VALUES (
    p_actor_id,
    COALESCE(NULLIF(pg_catalog.btrim(p_actor_name), ''), 'admin'),
    'system',
    'Updated Stage 4 plan limits',
    'admin_plan_limits',
    pg_catalog.jsonb_build_object('quotaCount', v_quota_count, 'atomic', true)
  );

  RETURN pg_catalog.jsonb_build_object('updated_at', v_saved_at);
END;
$$;

REVOKE ALL ON FUNCTION public.save_admin_plan_limits(uuid, text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_admin_plan_limits(uuid, text, jsonb, timestamptz) TO service_role;
