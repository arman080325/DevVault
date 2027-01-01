-- ============================================================================
-- DevVault — More Feedback Categories and a Custom One
--
-- Widens the list of categories and stores the name people write themselves.
-- Only adds: existing reports keep their category and nothing is rewritten.
--
-- REVERSIBILITY (after moving reports out of the new categories):
--   ALTER TABLE public.beta_feedback DROP COLUMN custom_category;
--   and put back the previous category check.
-- ============================================================================

ALTER TABLE public.beta_feedback
  ADD COLUMN IF NOT EXISTS custom_category TEXT
  CONSTRAINT beta_feedback_custom_category_check
  CHECK (custom_category IS NULL OR length(trim(custom_category)) BETWEEN 2 AND 40);

ALTER TABLE public.beta_feedback
  DROP CONSTRAINT IF EXISTS beta_feedback_category_check;

ALTER TABLE public.beta_feedback
  ADD CONSTRAINT beta_feedback_category_check
  CHECK (category IN (
    'bug', 'ux', 'feature', 'performance', 'account', 'sync', 'mobile', 'content', 'other'
  ));
