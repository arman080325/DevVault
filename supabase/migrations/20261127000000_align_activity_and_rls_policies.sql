-- ============================================================================
-- DevVault Migration: 20261127000000_align_activity_and_rls_policies.sql
-- Phase: 06 — Backend Integrity & Reliability
-- Workstream: 02 — Database Schema & Row Level Security Alignment
--
-- TARGET FINDINGS RESOLVED:
-- 1. SCHEMA-01: Activity event type constraint mismatch
--    Expands check constraint on public.activity_events to permit all legitimate
--    application events: CAPTURED, EXPLORED, COMPLETED, FAVORITED, PINNED,
--    UNPINNED, UPDATED, COLLECTION_CREATED, COLLECTION_ADDED.
-- 2. RLS-01: Missing UPDATE policy on public.resource_tags
--    Adds an ownership-verified UPDATE policy on public.resource_tags enabling
--    safe PostgREST upsert and tag relationship updates.
-- 3. RLS-02: Missing UPDATE policy on public.tags
--    Adds an ownership-verified UPDATE policy on public.tags enabling tag renames
--    while enforcing strict tenant isolation and preventing ownership transfer.
--
-- SAFETY & DESIGN PRINCIPLES:
-- - Non-destructive and additive.
-- - Preserves all existing rows, foreign keys, and indexes.
-- - Existing SELECT, INSERT, and DELETE policies remain unchanged.
-- - Enforces auth.uid() database-level tenant isolation.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- SECTION 1: SCHEMA-01 — ACTIVITY EVENT CONSTRAINT ALIGNMENT
-- ----------------------------------------------------------------------------

-- Guarded, idempotent check constraint alignment on activity_events.event_type.
-- - Targets strictly the canonical constraint 'activity_events_event_type_check'.
-- - Preserves all unrelated check constraints on activity_events.
-- - Safe for repeat SQL execution: skips modification if the 9 event types are already enforced.
-- - Drops and replaces only if missing or if constraint has an outdated/conflicting definition.
DO $$
DECLARE
  v_con_def text;
  v_expected_types text[] := ARRAY[
    'CAPTURED', 'EXPLORED', 'COMPLETED', 'FAVORITED', 'PINNED',
    'UNPINNED', 'UPDATED', 'COLLECTION_CREATED', 'COLLECTION_ADDED'
  ];
  v_type text;
BEGIN
  -- Inspect existing constraint definition on public.activity_events
  SELECT pg_get_constraintdef(con.oid)
  INTO v_con_def
  FROM pg_constraint con
  INNER JOIN pg_class rel ON rel.oid = con.conrelid
  INNER JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'activity_events'
    AND con.conname = 'activity_events_event_type_check'
    AND con.contype = 'c';

  -- Verify whether all 9 canonical event types are already present
  IF v_con_def IS NOT NULL THEN
    FOREACH v_type IN ARRAY v_expected_types LOOP
      IF v_con_def NOT LIKE '%' || quote_literal(v_type) || '%' THEN
        v_con_def := NULL;
        EXIT;
      END IF;
    END LOOP;
  END IF;

  -- If constraint does not exist or has an outdated/conflicting definition, replace it
  IF v_con_def IS NULL THEN
    ALTER TABLE public.activity_events
      DROP CONSTRAINT IF EXISTS activity_events_event_type_check;

    ALTER TABLE public.activity_events
      ADD CONSTRAINT activity_events_event_type_check
      CHECK (event_type IN (
        'CAPTURED',
        'EXPLORED',
        'COMPLETED',
        'FAVORITED',
        'PINNED',
        'UNPINNED',
        'UPDATED',
        'COLLECTION_CREATED',
        'COLLECTION_ADDED'
      ));
  END IF;
END $$;

COMMENT ON CONSTRAINT activity_events_event_type_check ON public.activity_events IS
  'Permits legitimate DevVault application event types while rejecting unauthorized values.';

-- ----------------------------------------------------------------------------
-- SECTION 2: RLS-01 — RESOURCE_TAGS UPDATE POLICY
-- ----------------------------------------------------------------------------

-- Ensure RLS remains enabled on resource_tags
ALTER TABLE public.resource_tags ENABLE ROW LEVEL SECURITY;

-- Drop prior policy if exists to allow safe re-runs
DROP POLICY IF EXISTS "Users can update tags on their own resources" ON public.resource_tags;

-- Add UPDATE policy scoped strictly to resource and tag ownership
CREATE POLICY "Users can update tags on their own resources"
  ON public.resource_tags FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM public.resources r
      WHERE r.id = resource_tags.resource_id
      AND r.user_id = auth.uid()
    )
    AND EXISTS (
      SELECT 1 FROM public.tags t
      WHERE t.id = resource_tags.tag_id
      AND t.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.resources r
      WHERE r.id = resource_tags.resource_id
      AND r.user_id = auth.uid()
    )
    AND EXISTS (
      SELECT 1 FROM public.tags t
      WHERE t.id = resource_tags.tag_id
      AND t.user_id = auth.uid()
    )
  );

COMMENT ON POLICY "Users can update tags on their own resources" ON public.resource_tags IS
  'Allows authenticated users to update resource-tag relationships only when they own both the resource and the tag.';

-- ----------------------------------------------------------------------------
-- SECTION 3: RLS-02 — TAGS UPDATE POLICY
-- ----------------------------------------------------------------------------

-- Ensure RLS remains enabled on tags
ALTER TABLE public.tags ENABLE ROW LEVEL SECURITY;

-- Drop prior policy if exists to allow safe re-runs
DROP POLICY IF EXISTS "Users can update their own tags" ON public.tags;

-- Add UPDATE policy scoped to tag ownership, preventing ownership transfer
CREATE POLICY "Users can update their own tags"
  ON public.tags FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

COMMENT ON POLICY "Users can update their own tags" ON public.tags IS
  'Allows authenticated users to update their own tags (e.g. rename) while preventing transfer of ownership to other accounts.';

-- ============================================================================
-- VERIFICATION QUERIES (Run to verify migration outcome in SQL editor)
-- ============================================================================
-- 1. Verify activity_events check constraint definition:
--    SELECT conname, pg_get_constraintdef(oid)
--    FROM pg_constraint
--    WHERE conname = 'activity_events_event_type_check';
--
-- 2. Verify all RLS policies on public.resource_tags:
--    SELECT policyname, permissive, roles, cmd, qual, with_check
--    FROM pg_policies
--    WHERE schemaname = 'public' AND tablename = 'resource_tags';
--
-- 3. Verify all RLS policies on public.tags:
--    SELECT policyname, permissive, roles, cmd, qual, with_check
--    FROM pg_policies
--    WHERE schemaname = 'public' AND tablename = 'tags';
-- ============================================================================
