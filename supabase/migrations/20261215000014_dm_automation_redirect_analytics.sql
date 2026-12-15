-- ==============================================================================
-- ClipAndPost — DM Automation Promotional Redirect & Event Analytics Migration
-- Migration: 20261215000014_dm_automation_redirect_analytics.sql
-- Description: Adds opaque public redirect tokens to dm_automations and
--              event-level tracking for promotional redirect visits and
--              destination access clicks.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

ALTER TABLE public.dm_automations
  ADD COLUMN IF NOT EXISTS public_token TEXT;

UPDATE public.dm_automations
SET public_token = replace(
  replace(
    rtrim(encode(gen_random_bytes(16), 'base64'), '='),
    '+',
    '-'
  ),
  '/',
  '_'
)
WHERE public_token IS NULL OR btrim(public_token) = '';

ALTER TABLE public.dm_automations
  ALTER COLUMN public_token SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_dm_automations_public_token
  ON public.dm_automations(public_token);

CREATE TABLE IF NOT EXISTS public.dm_automation_redirect_events (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES public.dm_automations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  public_token TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('redirect_visit', 'destination_click')),
  visitor_hash TEXT NOT NULL,
  visit_session_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_dm_auto_redirect_events_auto_type
  ON public.dm_automation_redirect_events(automation_id, event_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_dm_auto_redirect_events_dedupe_session
  ON public.dm_automation_redirect_events(public_token, event_type, visit_session_id);

CREATE INDEX IF NOT EXISTS idx_dm_auto_redirect_events_dedupe_visitor
  ON public.dm_automation_redirect_events(public_token, event_type, visitor_hash, created_at DESC);

ALTER TABLE public.dm_automation_redirect_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own dm automation redirect events" ON public.dm_automation_redirect_events;
CREATE POLICY "Users can view own dm automation redirect events"
  ON public.dm_automation_redirect_events FOR SELECT
  USING (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Service role can manage dm automation redirect events" ON public.dm_automation_redirect_events;
CREATE POLICY "Service role can manage dm automation redirect events"
  ON public.dm_automation_redirect_events FOR ALL
  USING (
    auth.role() = 'service_role'
    OR auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  )
  WITH CHECK (
    auth.role() = 'service_role'
    OR auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

GRANT ALL ON TABLE public.dm_automation_redirect_events TO postgres, service_role, authenticated, anon;

NOTIFY pgrst, 'reload schema';
