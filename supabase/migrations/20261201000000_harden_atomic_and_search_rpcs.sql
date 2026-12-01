-- ============================================================================
-- DevVault Migration: 20261201000000_harden_atomic_and_search_rpcs.sql
-- Phase: 08 — Persistence & Runtime Reliability
-- Workstream: 01 — Cloud Transaction Integrity & Error Propagation
--
-- TARGET FINDINGS RESOLVED:
-- 1. DB-01 (CRITICAL): Fix create_resource_atomic duplicate-path variable
--    count mismatch (3 expressions selected into 2 variables) and eliminate
--    double row_to_json(v_existing_record) wrapping that nested the resource
--    inside {"row_to_json": {...}}. Both duplicate branches (by client UUID
--    and by normalized_url) now select into typed public.resources%ROWTYPE,
--    query authoritative persisted tags/collection links, and return the exact
--    same flat JSON resource object as the non-duplicate path.
-- 2. DB-04 (MEDIUM): Harden public.search_user_resources search_path and
--    revoke EXECUTE privilege from anon and PUBLIC (restricting to authenticated).
-- 3. DB-05 (MEDIUM): Mitigate case-sensitivity tag race conditions inside
--    create_resource_atomic with an expression index on (user_id, lower(name))
--    and exception-safe retry lookup on unique_violation.
--
-- SECURITY & DEPLOYMENT PRINCIPLES:
-- - Forward-only, additive, and idempotent.
-- - Preserves SECURITY INVOKER and auth.uid() tenant enforcement.
-- - Does NOT modify historical migration 20261128000000_create_resource_atomic.sql.
-- - Rollback: Re-apply 20261128000000_create_resource_atomic.sql / 010_pagination_performance.sql.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- SECTION 1: DB-05 — CASE-INSENSITIVE TAG LOOKUP INDEX
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_tags_user_lower_name
  ON public.tags (user_id, lower(name));

-- ----------------------------------------------------------------------------
-- SECTION 2: DB-01 & DB-05 — HARDEN public.create_resource_atomic
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_resource_atomic(
  p_title TEXT,
  p_id UUID DEFAULT NULL,
  p_original_url TEXT DEFAULT NULL,
  p_normalized_url TEXT DEFAULT NULL,
  p_description TEXT DEFAULT NULL,
  p_thumbnail_url TEXT DEFAULT NULL,
  p_source_domain TEXT DEFAULT NULL,
  p_platform TEXT DEFAULT 'WEBSITE',
  p_category TEXT DEFAULT 'General',
  p_status TEXT DEFAULT 'To explore',
  p_personal_notes TEXT DEFAULT NULL,
  p_read_time TEXT DEFAULT '5 min read',
  p_is_pinned BOOLEAN DEFAULT FALSE,
  p_is_favorite BOOLEAN DEFAULT FALSE,
  p_progress INTEGER DEFAULT 0,
  p_tags TEXT[] DEFAULT '{}'::TEXT[],
  p_collection_id UUID DEFAULT NULL,
  p_collection_name TEXT DEFAULT NULL,
  p_event_metadata JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_resource_id UUID;
  v_existing_row public.resources%ROWTYPE;
  v_resource_row public.resources%ROWTYPE;
  v_tag_name TEXT;
  v_clean_tag TEXT;
  v_tag_id UUID;
  v_resolved_tags TEXT[] := '{}'::TEXT[];
  v_resolved_collection_id UUID := NULL;
  v_resolved_collection_name TEXT := NULL;
  v_activity_id UUID := NULL;
  v_event_meta JSONB;
BEGIN
  -- 1. Strict Authentication Check
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required: auth.uid() is null'
      USING ERRCODE = '28000';
  END IF;

  -- Validate title
  IF p_title IS NULL OR trim(p_title) = '' THEN
    RAISE EXCEPTION 'Resource title cannot be empty'
      USING ERRCODE = '23502';
  END IF;

  -- 2. Idempotency Check: Client-Provided UUID
  IF p_id IS NOT NULL THEN
    SELECT r.*
    INTO v_existing_row
    FROM public.resources r
    WHERE r.id = p_id;

    IF FOUND THEN
      IF v_existing_row.user_id = v_user_id THEN
        -- Verified duplicate belonging to the authenticated user:
        -- Query authoritative persisted tags and collection links (do not overwrite)
        SELECT COALESCE(array_agg(t.name ORDER BY t.name), '{}'::TEXT[])
        INTO v_resolved_tags
        FROM public.resource_tags rt
        JOIN public.tags t ON t.id = rt.tag_id
        WHERE rt.resource_id = v_existing_row.id
          AND t.user_id = v_user_id;

        SELECT c.id, c.name
        INTO v_resolved_collection_id, v_resolved_collection_name
        FROM public.collection_resources cr
        JOIN public.collections c ON c.id = cr.collection_id
        WHERE cr.resource_id = v_existing_row.id
          AND c.user_id = v_user_id
        ORDER BY cr.created_at ASC
        LIMIT 1;

        RETURN jsonb_build_object(
          'resource', row_to_json(v_existing_row),
          'tags', COALESCE(v_resolved_tags, '{}'::TEXT[]),
          'collection_id', v_resolved_collection_id,
          'collection_name', v_resolved_collection_name,
          'activity_event_id', NULL,
          'is_duplicate', TRUE
        );
      ELSE
        RAISE EXCEPTION 'Unauthorized: Resource ID already belongs to another user'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  -- 3. Idempotency Check: Normalized URL per user
  IF p_normalized_url IS NOT NULL AND trim(p_normalized_url) != '' THEN
    SELECT r.*
    INTO v_existing_row
    FROM public.resources r
    WHERE r.user_id = v_user_id
      AND r.normalized_url = trim(p_normalized_url);

    IF FOUND THEN
      -- Verified URL duplicate in authenticated user's vault:
      -- Query authoritative persisted tags and collection links (do not overwrite)
      SELECT COALESCE(array_agg(t.name ORDER BY t.name), '{}'::TEXT[])
      INTO v_resolved_tags
      FROM public.resource_tags rt
      JOIN public.tags t ON t.id = rt.tag_id
      WHERE rt.resource_id = v_existing_row.id
        AND t.user_id = v_user_id;

      SELECT c.id, c.name
      INTO v_resolved_collection_id, v_resolved_collection_name
      FROM public.collection_resources cr
      JOIN public.collections c ON c.id = cr.collection_id
      WHERE cr.resource_id = v_existing_row.id
        AND c.user_id = v_user_id
      ORDER BY cr.created_at ASC
      LIMIT 1;

      RETURN jsonb_build_object(
        'resource', row_to_json(v_existing_row),
        'tags', COALESCE(v_resolved_tags, '{}'::TEXT[]),
        'collection_id', v_resolved_collection_id,
        'collection_name', v_resolved_collection_name,
        'activity_event_id', NULL,
        'is_duplicate', TRUE
      );
    END IF;
  END IF;

  -- 4. Insert Primary Resource
  v_resource_id := COALESCE(p_id, gen_random_uuid());

  INSERT INTO public.resources (
    id,
    user_id,
    title,
    original_url,
    normalized_url,
    description,
    thumbnail_url,
    source_domain,
    platform,
    category,
    status,
    personal_notes,
    read_time,
    is_pinned,
    is_favorite,
    progress,
    created_at,
    updated_at
  ) VALUES (
    v_resource_id,
    v_user_id,
    trim(p_title),
    p_original_url,
    NULLIF(trim(p_normalized_url), ''),
    p_description,
    p_thumbnail_url,
    p_source_domain,
    COALESCE(p_platform, 'WEBSITE'),
    COALESCE(p_category, 'General'),
    COALESCE(p_status, 'To explore'),
    p_personal_notes,
    COALESCE(p_read_time, '5 min read'),
    COALESCE(p_is_pinned, FALSE),
    COALESCE(p_is_favorite, FALSE),
    COALESCE(p_progress, 0),
    timezone('utc'::text, now()),
    timezone('utc'::text, now())
  ) RETURNING * INTO v_resource_row;

  -- 5. Process Tags (Atomic resolution, case-insensitive lookup, and concurrency safety)
  IF p_tags IS NOT NULL AND array_length(p_tags, 1) > 0 THEN
    FOREACH v_tag_name IN ARRAY p_tags LOOP
      v_clean_tag := trim(v_tag_name);
      IF v_clean_tag != '' THEN
        v_tag_id := NULL;

        -- Case-insensitive lookup first to reuse canonical casing
        SELECT t.id INTO v_tag_id
        FROM public.tags t
        WHERE t.user_id = v_user_id
          AND lower(t.name) = lower(v_clean_tag)
        ORDER BY t.created_at ASC
        LIMIT 1;

        IF v_tag_id IS NULL THEN
          BEGIN
            INSERT INTO public.tags (user_id, name)
            VALUES (v_user_id, v_clean_tag)
            ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name
            RETURNING id INTO v_tag_id;
          EXCEPTION WHEN unique_violation THEN
            SELECT t.id INTO v_tag_id
            FROM public.tags t
            WHERE t.user_id = v_user_id
              AND lower(t.name) = lower(v_clean_tag)
            ORDER BY t.created_at ASC
            LIMIT 1;
          END;
        END IF;

        IF v_tag_id IS NOT NULL THEN
          INSERT INTO public.resource_tags (resource_id, tag_id)
          VALUES (v_resource_id, v_tag_id)
          ON CONFLICT (resource_id, tag_id) DO NOTHING;

          IF NOT (v_clean_tag = ANY(v_resolved_tags)) THEN
            v_resolved_tags := array_append(v_resolved_tags, v_clean_tag);
          END IF;
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- 6. Validate & Associate Collection
  IF p_collection_id IS NOT NULL THEN
    SELECT c.id, c.name INTO v_resolved_collection_id, v_resolved_collection_name
    FROM public.collections c
    WHERE c.id = p_collection_id
      AND c.user_id = v_user_id;

    IF v_resolved_collection_id IS NULL THEN
      RAISE EXCEPTION 'Collection with ID % not found or not owned by user', p_collection_id
        USING ERRCODE = '42501';
    END IF;
  ELSIF p_collection_name IS NOT NULL AND trim(p_collection_name) != '' THEN
    SELECT c.id, c.name INTO v_resolved_collection_id, v_resolved_collection_name
    FROM public.collections c
    WHERE c.user_id = v_user_id
      AND lower(c.name) = lower(trim(p_collection_name));
  END IF;

  IF v_resolved_collection_id IS NOT NULL THEN
    INSERT INTO public.collection_resources (collection_id, resource_id)
    VALUES (v_resolved_collection_id, v_resource_id)
    ON CONFLICT (collection_id, resource_id) DO NOTHING;
  END IF;

  -- 7. Log Activity Event Atomically
  v_event_meta := jsonb_build_object(
    'title', v_resource_row.title,
    'platform', v_resource_row.platform
  );

  IF p_event_metadata IS NOT NULL THEN
    v_event_meta := v_event_meta || p_event_metadata;
  END IF;

  INSERT INTO public.activity_events (
    user_id,
    resource_id,
    event_type,
    metadata,
    created_at
  ) VALUES (
    v_user_id,
    v_resource_id,
    'CAPTURED',
    v_event_meta,
    timezone('utc'::text, now())
  ) RETURNING id INTO v_activity_id;

  -- 8. Return Comprehensive Structured Output (flat resource object)
  RETURN jsonb_build_object(
    'resource', row_to_json(v_resource_row),
    'tags', v_resolved_tags,
    'collection_id', v_resolved_collection_id,
    'collection_name', v_resolved_collection_name,
    'activity_event_id', v_activity_id,
    'is_duplicate', FALSE
  );
END;
$$;

-- Re-affirm least-privilege permissions on create_resource_atomic
REVOKE ALL ON FUNCTION public.create_resource_atomic(TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER, TEXT[], UUID, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_resource_atomic(TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER, TEXT[], UUID, TEXT, JSONB) FROM anon;
REVOKE ALL ON FUNCTION public.create_resource_atomic(TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER, TEXT[], UUID, TEXT, JSONB) FROM service_role;
GRANT EXECUTE ON FUNCTION public.create_resource_atomic(TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER, TEXT[], UUID, TEXT, JSONB) TO authenticated;

-- ----------------------------------------------------------------------------
-- SECTION 3: DB-04 — HARDEN public.search_user_resources PRIVILEGES & PATH
-- ----------------------------------------------------------------------------

ALTER FUNCTION public.search_user_resources(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], BOOLEAN, BOOLEAN, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN, INTEGER, INTEGER
) SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.search_user_resources(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], BOOLEAN, BOOLEAN, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN, INTEGER, INTEGER
) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.search_user_resources(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], BOOLEAN, BOOLEAN, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN, INTEGER, INTEGER
) FROM anon;

GRANT EXECUTE ON FUNCTION public.search_user_resources(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], BOOLEAN, BOOLEAN, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN, INTEGER, INTEGER
) TO authenticated;

