-- Phase Stage 2: Bounded UTC daily history aggregate RPC for Admin Overview Replay.
-- Authorization model:
--   - SECURITY INVOKER with empty search_path and fully qualified table references.
--   - Execution revoked from PUBLIC, anon, and authenticated.
--   - Execution granted exclusively to service_role (called server-side after requireAdmin()).
-- Privacy & bounds:
--   - Accepts only p_days BETWEEN 1 AND 90; rejects invalid ranges.
--   - Returns a single bounded JSONB aggregate object (<= 90 UTC day buckets).
--   - Never returns resource titles, URLs, notes, tags, or individual user identifiers.

CREATE INDEX IF NOT EXISTS idx_resources_created_at_global
  ON public.resources (created_at DESC);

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
      pg_catalog.count(f.id)::integer AS open_reports
    FROM day_series ds
    LEFT JOIN public.beta_feedback f
      ON (pg_catalog.timezone('UTC', f.created_at))::date <= ds.day_utc
     AND (
       f.resolved_at IS NULL
       OR (pg_catalog.timezone('UTC', f.resolved_at))::date > ds.day_utc
     )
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
    'events', v_events_json
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_history(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_history(integer) FROM anon;
REVOKE ALL ON FUNCTION public.admin_history(integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.admin_history(integer) TO service_role;
