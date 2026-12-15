-- ==============================================================================
-- ClipAndPost — Link in Bio Workspace Migration
-- Migration: 20261212000012_link_in_bio.sql
-- Description: Stores creator Link in Bio landing pages, ordered links,
--              appearance theme settings, social links, publication status,
--              and real page view / link click counts.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.link_in_bio_pages (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL,
  instagram_account_id TEXT NOT NULL DEFAULT '',
  slug TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  verified_badge BOOLEAN NOT NULL DEFAULT false,
  profile_image_key TEXT,
  profile_image_url TEXT,
  theme JSONB NOT NULL DEFAULT '{}'::jsonb,
  social_links JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'unpublished')),
  view_count BIGINT NOT NULL DEFAULT 0 CHECK (view_count >= 0),
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_link_in_bio_pages_user_id ON public.link_in_bio_pages(user_id);
CREATE INDEX IF NOT EXISTS idx_link_in_bio_pages_slug ON public.link_in_bio_pages(slug);
CREATE INDEX IF NOT EXISTS idx_link_in_bio_pages_account ON public.link_in_bio_pages(user_id, instagram_account_id);

CREATE TABLE IF NOT EXISTS public.link_in_bio_links (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES public.link_in_bio_pages(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  icon_name TEXT,
  thumbnail_key TEXT,
  thumbnail_url TEXT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  click_count BIGINT NOT NULL DEFAULT 0 CHECK (click_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_link_in_bio_links_page_order ON public.link_in_bio_links(page_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_link_in_bio_links_user_id ON public.link_in_bio_links(user_id);

ALTER TABLE public.link_in_bio_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.link_in_bio_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage own link in bio pages" ON public.link_in_bio_pages;
CREATE POLICY "Users can manage own link in bio pages"
  ON public.link_in_bio_pages FOR ALL
  USING (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  )
  WITH CHECK (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can manage own link in bio links" ON public.link_in_bio_links;
CREATE POLICY "Users can manage own link in bio links"
  ON public.link_in_bio_links FOR ALL
  USING (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  )
  WITH CHECK (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

CREATE OR REPLACE FUNCTION public.handle_link_in_bio_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS set_link_in_bio_pages_updated_at ON public.link_in_bio_pages;
CREATE TRIGGER set_link_in_bio_pages_updated_at
  BEFORE UPDATE ON public.link_in_bio_pages
  FOR EACH ROW EXECUTE FUNCTION public.handle_link_in_bio_updated_at();

DROP TRIGGER IF EXISTS set_link_in_bio_links_updated_at ON public.link_in_bio_links;
CREATE TRIGGER set_link_in_bio_links_updated_at
  BEFORE UPDATE ON public.link_in_bio_links
  FOR EACH ROW EXECUTE FUNCTION public.handle_link_in_bio_updated_at();

GRANT ALL ON TABLE public.link_in_bio_pages TO postgres, service_role, authenticated, anon;
GRANT ALL ON TABLE public.link_in_bio_links TO postgres, service_role, authenticated, anon;

NOTIFY pgrst, 'reload schema';
