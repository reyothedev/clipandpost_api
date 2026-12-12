-- ==============================================================================
-- ClipAndPost — Multi-Instagram Account Support Migration
-- Migration: 20261212000011_multi_instagram_accounts.sql
-- Description: Stores account_type on instagram_accounts and associates projects
--              and schedules with a specific owned Instagram account.
-- ==============================================================================

ALTER TABLE public.instagram_accounts
  ADD COLUMN IF NOT EXISTS account_type TEXT NOT NULL DEFAULT 'PROFESSIONAL';

ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS instagram_account_id UUID REFERENCES public.instagram_accounts(id) ON DELETE SET NULL;

ALTER TABLE public.schedules
  ADD COLUMN IF NOT EXISTS instagram_account_id UUID REFERENCES public.instagram_accounts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_projects_instagram_account_id
  ON public.projects(instagram_account_id);

CREATE INDEX IF NOT EXISTS idx_schedules_instagram_account_id
  ON public.schedules(instagram_account_id);

NOTIFY pgrst, 'reload schema';
