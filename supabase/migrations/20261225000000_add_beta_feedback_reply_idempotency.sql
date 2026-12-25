-- ============================================================================
-- DevVault Migration: 20261225000000_add_beta_feedback_reply_idempotency.sql
-- Phase: Resend Phase 3 (Admin Reply Request-Level Idempotency)
--
-- PURPOSE:
--   Add nullable `idempotency_key UUID` to `public.beta_feedback_replies` with
--   a partial unique index scoped to `(feedback_id, author_id, idempotency_key)`
--   so retried or concurrent admin reply submissions cannot create duplicate
--   reply records or duplicate notification emails.
--
-- EXECUTION ORDER:
--   Run AFTER `20261223000000_create_admin_console_foundation.sql`.
--
-- ROLLBACK:
--   DROP INDEX IF EXISTS public.idx_beta_feedback_replies_idempotency;
--   ALTER TABLE public.beta_feedback_replies DROP COLUMN IF EXISTS idempotency_key;
-- ============================================================================

ALTER TABLE public.beta_feedback_replies
  ADD COLUMN IF NOT EXISTS idempotency_key UUID;

CREATE UNIQUE INDEX IF NOT EXISTS idx_beta_feedback_replies_idempotency
  ON public.beta_feedback_replies (feedback_id, author_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

