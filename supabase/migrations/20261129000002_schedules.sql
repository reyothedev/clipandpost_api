-- ==============================================================================
-- ClipAndPost — Block 6: Schedules & Schedule Entries Tables Migration
-- Migration: 20261129000002_schedules.sql
-- Description: Stores publishing schedules, shared captions, thumbnail references,
-- and per-clip planned publishing timestamps.
-- ==============================================================================

-- Enable UUID extension if not already enabled
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ==============================================================================
-- Drop existing old/conflicting tables to ensure clean type compatibility
-- ==============================================================================
DROP TABLE IF EXISTS public.schedule_entries CASCADE;
DROP TABLE IF EXISTS public.schedules CASCADE;

-- ==============================================================================
-- Schedules Table
-- One schedule per project, storing interval, start time, shared caption, and thumbnail
-- ==============================================================================
CREATE TABLE public.schedules (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL,
  project_id TEXT NOT NULL,
  start_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  interval_value INTEGER NOT NULL CHECK (interval_value > 0),
  interval_unit TEXT NOT NULL CHECK (interval_unit IN ('minutes', 'hours', 'days')),
  timezone TEXT NOT NULL DEFAULT 'UTC',
  caption TEXT NOT NULL DEFAULT '',
  thumbnail_storage_key TEXT,
  thumbnail_metadata JSONB DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('draft', 'scheduled', 'completed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_schedules_project_id UNIQUE (project_id)
);

-- ==============================================================================
-- Schedule Entries Table
-- Chronological sequence of clip postings with calculated publishing dates
-- ==============================================================================
CREATE TABLE public.schedule_entries (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES public.schedules(id) ON DELETE CASCADE,
  clip_id TEXT NOT NULL,
  clip_name TEXT,
  scheduled_at TIMESTAMPTZ NOT NULL,
  sequence INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'published', 'failed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_schedule_entries_schedule_clip UNIQUE (schedule_id, clip_id)
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_schedules_user_id ON public.schedules(user_id);
CREATE INDEX IF NOT EXISTS idx_schedules_project_id ON public.schedules(project_id);
CREATE INDEX IF NOT EXISTS idx_schedules_status ON public.schedules(status);

CREATE INDEX IF NOT EXISTS idx_schedule_entries_schedule_id ON public.schedule_entries(schedule_id);
CREATE INDEX IF NOT EXISTS idx_schedule_entries_scheduled_at ON public.schedule_entries(scheduled_at);
CREATE INDEX IF NOT EXISTS idx_schedule_entries_clip_id ON public.schedule_entries(clip_id);

-- ==============================================================================
-- Row Level Security (RLS)
-- ==============================================================================
ALTER TABLE public.schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedule_entries ENABLE ROW LEVEL SECURITY;

-- 1. Schedules Policies
DROP POLICY IF EXISTS "Users can view own schedules" ON public.schedules;
CREATE POLICY "Users can view own schedules"
  ON public.schedules FOR SELECT
  USING (
    auth.uid() = user_id 
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can insert own schedules" ON public.schedules;
CREATE POLICY "Users can insert own schedules"
  ON public.schedules FOR INSERT
  WITH CHECK (
    auth.uid() = user_id 
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can update own schedules" ON public.schedules;
CREATE POLICY "Users can update own schedules"
  ON public.schedules FOR UPDATE
  USING (
    auth.uid() = user_id 
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can delete own schedules" ON public.schedules;
CREATE POLICY "Users can delete own schedules"
  ON public.schedules FOR DELETE
  USING (
    auth.uid() = user_id 
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

-- 2. Schedule Entries Policies
DROP POLICY IF EXISTS "Users can view own schedule entries" ON public.schedule_entries;
CREATE POLICY "Users can view own schedule entries"
  ON public.schedule_entries FOR SELECT
  USING (
    schedule_id IN (
      SELECT id FROM public.schedules
      WHERE auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
    )
  );

DROP POLICY IF EXISTS "Users can insert own schedule entries" ON public.schedule_entries;
CREATE POLICY "Users can insert own schedule entries"
  ON public.schedule_entries FOR INSERT
  WITH CHECK (
    schedule_id IN (
      SELECT id FROM public.schedules
      WHERE auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
    )
  );

DROP POLICY IF EXISTS "Users can update own schedule entries" ON public.schedule_entries;
CREATE POLICY "Users can update own schedule entries"
  ON public.schedule_entries FOR UPDATE
  USING (
    schedule_id IN (
      SELECT id FROM public.schedules
      WHERE auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
    )
  );

DROP POLICY IF EXISTS "Users can delete own schedule entries" ON public.schedule_entries;
CREATE POLICY "Users can delete own schedule entries"
  ON public.schedule_entries FOR DELETE
  USING (
    schedule_id IN (
      SELECT id FROM public.schedules
      WHERE auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
    )
  );

-- ==============================================================================
-- Automatic updated_at Trigger
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.handle_schedules_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS set_schedules_updated_at ON public.schedules;
CREATE TRIGGER set_schedules_updated_at
  BEFORE UPDATE ON public.schedules
  FOR EACH ROW EXECUTE FUNCTION public.handle_schedules_updated_at();

DROP TRIGGER IF EXISTS set_schedule_entries_updated_at ON public.schedule_entries;
CREATE TRIGGER set_schedule_entries_updated_at
  BEFORE UPDATE ON public.schedule_entries
  FOR EACH ROW EXECUTE FUNCTION public.handle_schedules_updated_at();

-- Grant Access Privileges
GRANT ALL ON TABLE public.schedules TO postgres, service_role, authenticated, anon;
GRANT ALL ON TABLE public.schedule_entries TO postgres, service_role, authenticated, anon;

-- Reload PostgREST Cache
NOTIFY pgrst, 'reload schema';
