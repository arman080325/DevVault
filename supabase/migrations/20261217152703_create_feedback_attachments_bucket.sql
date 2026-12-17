-- ============================================================================
-- DevVault Migration: 20261217152703_create_feedback_attachments_bucket.sql
-- Phase: Beta Testing & Admin Console — Phase 3.2 (Private Storage Bucket)
--
-- PURPOSE:
--   Provision the private Supabase Storage bucket `feedback-attachments` for
--   beta feedback screenshot uploads (max 5 MB, JPEG/PNG/WebP only).
--
-- ACCESS-CONTROL MODEL:
--   - `public = false` (private bucket; no unauthenticated or public URLs).
--   - Zero `storage.objects` RLS policies are created for `public`, `anon`,
--     or `authenticated` roles.
--   - Direct client uploads, reads, updates, and deletes are disallowed; all
--     future attachment uploads and short-lived signed URL downloads must flow
--     exclusively through server-side API routes using `createAdminSupabase()`
--     after explicit user/admin authorization checks.
--   - Preserves all existing buckets (including `avatars`) untouched.
--
-- REVERSIBILITY:
--   - Bucket metadata removal (only when empty):
--       DELETE FROM storage.buckets WHERE id = 'feedback-attachments';
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'feedback-attachments',
  'feedback-attachments',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  public = false,
  file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']::text[];

