-- ==============================================================================
-- ClipAndPost — DM Automations Configuration Migration
-- Migration: 20261212000007_dm_automations.sql
-- Description: Stores DM automation configurations (trigger type, trigger settings,
--              reply text, optional CTA link button, and draft/active/paused state).
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.dm_automations (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL,
  instagram_account_id TEXT,
  instagram_username TEXT,
  name TEXT NOT NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('keyword_dm', 'comment_post', 'story_reply')),
  trigger_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  reply_message TEXT NOT NULL DEFAULT '',
  button_label TEXT,
  button_url TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused')),
  conversations_count INTEGER NOT NULL DEFAULT 0 CHECK (conversations_count >= 0),
  replies_count INTEGER NOT NULL DEFAULT 0 CHECK (replies_count >= 0),
  last_activity_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_dm_automations_user_id ON public.dm_automations(user_id);
CREATE INDEX IF NOT EXISTS idx_dm_automations_status ON public.dm_automations(status);
CREATE INDEX IF NOT EXISTS idx_dm_automations_trigger_type ON public.dm_automations(trigger_type);
CREATE INDEX IF NOT EXISTS idx_dm_automations_updated_at ON public.dm_automations(updated_at DESC);

ALTER TABLE public.dm_automations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own dm automations" ON public.dm_automations;
CREATE POLICY "Users can view own dm automations"
  ON public.dm_automations FOR SELECT
  USING (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can insert own dm automations" ON public.dm_automations;
CREATE POLICY "Users can insert own dm automations"
  ON public.dm_automations FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can update own dm automations" ON public.dm_automations;
CREATE POLICY "Users can update own dm automations"
  ON public.dm_automations FOR UPDATE
  USING (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can delete own dm automations" ON public.dm_automations;
CREATE POLICY "Users can delete own dm automations"
  ON public.dm_automations FOR DELETE
  USING (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

CREATE OR REPLACE FUNCTION public.handle_dm_automations_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS set_dm_automations_updated_at ON public.dm_automations;
CREATE TRIGGER set_dm_automations_updated_at
  BEFORE UPDATE ON public.dm_automations
  FOR EACH ROW EXECUTE FUNCTION public.handle_dm_automations_updated_at();

GRANT ALL ON TABLE public.dm_automations TO postgres, service_role, authenticated, anon;

NOTIFY pgrst, 'reload schema';
