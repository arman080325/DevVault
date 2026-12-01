-- ============================================================================
-- DevVault Migration: 20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql
-- Phase: 08 — Persistence & Runtime Reliability (WS1 Owner Review Corrections)
--
-- TARGET FINDINGS RESOLVED:
-- 1. DB-05 (MEDIUM): Replace non-unique idx_tags_user_lower_name with a
--    database-enforced UNIQUE INDEX on (user_id, lower(name)) AFTER explicitly
--    checking for pre-existing case-variant duplicates (never silently deleting
--    or merging existing user tags), and update create_resource_atomic so
--    concurrent case-variant inserts resolve to the exact same canonical row
--    and canonical tag name.
-- 2. DB-03 (HIGH): Add missing user-owned DELETE RLS policy on
--    public.activity_events so Clear Vault can purge activity_events cleanly
--    under authenticated RLS.
--
-- SAFETY & DEPLOYMENT PRINCIPLES:
-- - Strictly forward-only, additive, and preserves all prior migrations.
-- - NEVER deletes or merges pre-existing user tags automatically. If case-variant
--   duplicates exist in public.tags, the pre-check halts loudly with diagnostics
--   so the owner can reconcile resource_tags safely before re-running.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- SECTION 1: DB-05 — INSPECT EXISTING TAG DATA & ENFORCE UNIQUE (user_id, lower(name))
-- ----------------------------------------------------------------------------

DO $$
DECLARE
  v_dup_group_count INTEGER := 0;
  v_sample_groups TEXT := '';
BEGIN
  SELECT COUNT(*)
  INTO v_dup_group_count
  FROM (
    SELECT 1
    FROM public.tags
    GROUP BY user_id, lower(name)
    HAVING COUNT(*) > 1
  ) dup_groups;

  IF v_dup_group_count > 0 THEN
    SELECT COALESCE(
      string_agg(
        format('(user_id=%s, lower_name=%L, variants=%s)', user_id, lower_name, variants),
        '; '
      ),
      ''
    )
    INTO v_sample_groups
    FROM (
      SELECT
        user_id,
        lower(name) AS lower_name,
        string_agg(format('%L [%s]', name, id), ', ' ORDER BY created_at ASC, id ASC) AS variants
      FROM public.tags
      GROUP BY user_id, lower(name)
      HAVING COUNT(*) > 1
      ORDER BY MIN(created_at) ASC
      LIMIT 5
    ) sample_rows;

    RAISE EXCEPTION
      'DB-05 migration halted: found % existing case-variant duplicate tag group(s) in public.tags (sample: %). Reconcile public.resource_tags references and duplicate tags explicitly before enforcing uq_tags_user_lower_name; no rows were deleted or merged.',
      v_dup_group_count,
      v_sample_groups
      USING ERRCODE = '23505';
  END IF;
END $$;

-- Drop the prior non-unique lookup index if present and replace with UNIQUE index.
-- Note: Existing CONSTRAINT uq_user_tag_name UNIQUE (user_id, name) is preserved
-- for backward compatibility with exact-name ON CONFLICT clauses, while
-- uq_tags_user_lower_name enforces strict case-insensitive uniqueness per user.
DROP INDEX IF EXISTS public.idx_tags_user_lower_name;

CREATE UNIQUE INDEX IF NOT EXISTS uq_tags_user_lower_name
  ON public.tags (user_id, lower(name));

-- ----------------------------------------------------------------------------
-- SECTION 2: DB-05 — UPDATE create_resource_atomic TO RETURN CANONICAL TAG NAME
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
  v_canonical_tag_name TEXT;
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

  -- 5. Process Tags (Database-enforced CI uniqueness + canonical tag name return)
  IF p_tags IS NOT NULL AND array_length(p_tags, 1) > 0 THEN
    FOREACH v_tag_name IN ARRAY p_tags LOOP
      v_clean_tag := trim(v_tag_name);
      IF v_clean_tag != '' THEN
        v_tag_id := NULL;
        v_canonical_tag_name := NULL;

        SELECT t.id, t.name INTO v_tag_id, v_canonical_tag_name
        FROM public.tags t
        WHERE t.user_id = v_user_id
          AND lower(t.name) = lower(v_clean_tag)
        ORDER BY t.created_at ASC, t.id ASC
        LIMIT 1;

        IF v_tag_id IS NULL THEN
          BEGIN
            INSERT INTO public.tags (user_id, name)
            VALUES (v_user_id, v_clean_tag)
            RETURNING id, name INTO v_tag_id, v_canonical_tag_name;
          EXCEPTION WHEN unique_violation THEN
            SELECT t.id, t.name INTO v_tag_id, v_canonical_tag_name
            FROM public.tags t
            WHERE t.user_id = v_user_id
              AND lower(t.name) = lower(v_clean_tag)
            ORDER BY t.created_at ASC, t.id ASC
            LIMIT 1;
          END;
        END IF;

        IF v_tag_id IS NOT NULL THEN
          INSERT INTO public.resource_tags (resource_id, tag_id)
          VALUES (v_resource_id, v_tag_id)
          ON CONFLICT (resource_id, tag_id) DO NOTHING;

          v_canonical_tag_name := COALESCE(v_canonical_tag_name, v_clean_tag);
          IF NOT (v_canonical_tag_name = ANY(v_resolved_tags)) THEN
            v_resolved_tags := array_append(v_resolved_tags, v_canonical_tag_name);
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

  -- 8. Return Comprehensive Structured Output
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

REVOKE ALL ON FUNCTION public.create_resource_atomic(TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER, TEXT[], UUID, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_resource_atomic(TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER, TEXT[], UUID, TEXT, JSONB) FROM anon;
REVOKE ALL ON FUNCTION public.create_resource_atomic(TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER, TEXT[], UUID, TEXT, JSONB) FROM service_role;
GRANT EXECUTE ON FUNCTION public.create_resource_atomic(TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER, TEXT[], UUID, TEXT, JSONB) TO authenticated;

-- ----------------------------------------------------------------------------
-- SECTION 3: DB-03 — ENABLE AUTHENTICATED DELETE POLICY ON public.activity_events
-- ----------------------------------------------------------------------------

ALTER TABLE public.activity_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can delete their own activity events" ON public.activity_events;
CREATE POLICY "Users can delete their own activity events"
  ON public.activity_events FOR DELETE
  USING (auth.uid() = user_id);

COMMENT ON POLICY "Users can delete their own activity events" ON public.activity_events IS
  'Allows authenticated users to purge their own activity events during Clear Vault without affecting other tenants.';

-- ============================================================================
-- MANUAL OWNER DIAGNOSTIC & RECONCILIATION PLAYBOOK (NOT EXECUTED AUTOMATICALLY)
-- ============================================================================
-- If Section 1 halts due to pre-existing case-variant duplicate tags, inspect:
--   SELECT user_id, lower(name) AS lower_name,
--          array_agg(id ORDER BY created_at ASC, id ASC) AS tag_ids,
--          array_agg(name ORDER BY created_at ASC, id ASC) AS tag_names
--   FROM public.tags
--   GROUP BY user_id, lower(name)
--   HAVING COUNT(*) > 1;
--
-- Re-point resource_tags manually in a reviewed transaction before removing duplicates:
--   -- 1. Move resource_tags from duplicate tag_ids to canonical tag_ids[1]
--   --    with ON CONFLICT (resource_id, tag_id) DO NOTHING
--   -- 2. Delete redundant resource_tags & duplicate tag rows only after owner review
--   -- 3. Re-run this migration to create uq_tags_user_lower_name.

