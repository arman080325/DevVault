-- Stage 3: Persistent Admin Telemetry Tables
--   - public.email_events: Durable Resend webhook delivery/bounce/complaint events
--   - public.page_vitals: Browser Web Vitals (FCP, LCP, INP, CLS) by route and device
--   - public.service_checks: Historical database & storage probe heartbeats
--
-- Security model:
--   - RLS enabled with NO policies (deny-by-default for anon/authenticated).
--   - All privileges revoked from PUBLIC, anon, and authenticated.
--   - Granted exclusively to service_role (server-side ingestion & requireAdmin() reads).
--   - No private vault titles, URLs, notes, email addresses, or message bodies are stored.

CREATE TABLE IF NOT EXISTS public.email_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider_event_id text NOT NULL UNIQUE,
  message_id text NOT NULL,
  workflow text NOT NULL,
  event text NOT NULL CHECK (event IN ('accepted', 'delivered', 'bounced', 'complained', 'failed')),
  recipient_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.page_vitals (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  route text NOT NULL,
  device text NOT NULL CHECK (device IN ('phone', 'desktop')),
  metric text NOT NULL CHECK (metric IN ('FCP', 'LCP', 'INP', 'CLS')),
  value double precision NOT NULL CHECK (value >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.service_checks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  service text NOT NULL,
  ok boolean NOT NULL,
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_events_created_at
  ON public.email_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_page_vitals_route_device_metric_created
  ON public.page_vitals (route, device, metric, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_service_checks_service_created
  ON public.service_checks (service, created_at DESC);

ALTER TABLE public.email_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.page_vitals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.service_checks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.email_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.page_vitals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.service_checks FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.email_events TO service_role;
GRANT ALL ON TABLE public.page_vitals TO service_role;
GRANT ALL ON TABLE public.service_checks TO service_role;
