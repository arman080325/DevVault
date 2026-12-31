-- Closes two warnings from the Supabase security advisor. No table or row changes.

-- 1. A trigger function without a fixed search_path.
ALTER FUNCTION public.handle_updated_at() SET search_path = '';

-- 2. A SECURITY DEFINER trigger function that anyone could call through the API.
--    Triggers do not need this privilege, so new accounts still get their profile.
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
