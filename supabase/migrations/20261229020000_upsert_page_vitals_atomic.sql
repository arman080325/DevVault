-- Atomic Web Vitals upsert preserving maximum CLS per page-load sample_key
CREATE OR REPLACE FUNCTION public.upsert_page_vital(
  p_route text,
  p_device text,
  p_metric text,
  p_value double precision,
  p_sample_key text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_sample_key IS NULL OR btrim(p_sample_key) = '' THEN
    INSERT INTO public.page_vitals (route, device, metric, value)
    VALUES (p_route, p_device, p_metric, p_value);
    RETURN;
  END IF;

  INSERT INTO public.page_vitals (route, device, metric, value, sample_key)
  VALUES (p_route, p_device, p_metric, p_value, p_sample_key)
  ON CONFLICT (sample_key) DO UPDATE
  SET value = CASE
    WHEN public.page_vitals.metric = 'CLS'
      THEN GREATEST(public.page_vitals.value, EXCLUDED.value)
    ELSE EXCLUDED.value
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_page_vital(text, text, text, double precision, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_page_vital(text, text, text, double precision, text) TO service_role;
