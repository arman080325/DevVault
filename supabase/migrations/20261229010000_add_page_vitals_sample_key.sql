-- Stage 3 forward migration: stable per-page-load sample_key for idempotent CLS upserts
ALTER TABLE public.page_vitals
  ADD COLUMN IF NOT EXISTS sample_key text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_page_vitals_sample_key
  ON public.page_vitals (sample_key);
