-- ==============================================================================
-- ClipAndPost — Link in Bio Promotional Redirect & Event Analytics Migration
-- Migration: 20261215000013_link_in_bio_redirect_analytics.sql
-- Description: Adds optional link descriptions, opaque public redirect tokens,
--              and event-level tracking for promotional redirect page visits
--              and destination continue clicks.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

ALTER TABLE public.link_in_bio_links
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS public_token TEXT;

UPDATE public.link_in_bio_links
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

ALTER TABLE public.link_in_bio_links
  ALTER COLUMN public_token SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_link_in_bio_links_public_token
  ON public.link_in_bio_links(public_token);

CREATE TABLE IF NOT EXISTS public.link_in_bio_events (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES public.link_in_bio_pages(id) ON DELETE CASCADE,
  link_id TEXT REFERENCES public.link_in_bio_links(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  public_token TEXT NOT NULL,
  link_kind TEXT NOT NULL DEFAULT 'link' CHECK (link_kind IN ('link', 'social')),
  event_type TEXT NOT NULL CHECK (event_type IN ('redirect_visit', 'destination_click')),
  visitor_hash TEXT NOT NULL,
  visit_session_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_link_in_bio_events_page_type
  ON public.link_in_bio_events(page_id, event_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_link_in_bio_events_link_type
  ON public.link_in_bio_events(link_id, event_type);

CREATE INDEX IF NOT EXISTS idx_link_in_bio_events_dedupe_session
  ON public.link_in_bio_events(public_token, event_type, visit_session_id);

CREATE INDEX IF NOT EXISTS idx_link_in_bio_events_dedupe_visitor
  ON public.link_in_bio_events(public_token, event_type, visitor_hash, created_at DESC);

ALTER TABLE public.link_in_bio_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own link in bio events" ON public.link_in_bio_events;
CREATE POLICY "Users can view own link in bio events"
  ON public.link_in_bio_events FOR SELECT
  USING (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Service role can manage link in bio events" ON public.link_in_bio_events;
CREATE POLICY "Service role can manage link in bio events"
  ON public.link_in_bio_events FOR ALL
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

GRANT ALL ON TABLE public.link_in_bio_events TO postgres, service_role, authenticated, anon;

NOTIFY pgrst, 'reload schema';
