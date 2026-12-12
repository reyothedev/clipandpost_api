-- ==============================================================================
-- ClipAndPost — Enforce Global Instagram Account Uniqueness
-- Migration: 20261212000010_instagram_account_uniqueness.sql
-- Description: Prevents the same Instagram account (instagram_user_id) from being
--              connected to multiple ClipAndPost accounts, even after disconnect.
-- ==============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS uq_instagram_accounts_instagram_user_id
  ON public.instagram_accounts(instagram_user_id);

NOTIFY pgrst, 'reload schema';
