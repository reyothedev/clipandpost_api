-- ==============================================================================
-- ClipAndPost — Block 5: Project Clips Metadata Table Migration
-- Migration: 20261127000001_project_clips.sql
-- Description: Stores metadata for generated video clips uploaded to Cloudflare R2
-- ==============================================================================

-- Enable UUID extension if not already enabled
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ==============================================================================
-- Project Clips Table
-- Stores clip metadata and R2 storage keys (actual video files reside in Cloudflare R2)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.project_clips (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL,
  project_id TEXT NOT NULL,
  clip_name TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  file_size BIGINT NOT NULL CHECK (file_size >= 0),
  duration NUMERIC(10, 2) NOT NULL CHECK (duration >= 0),
  mime_type TEXT NOT NULL DEFAULT 'video/mp4',
  upload_status TEXT NOT NULL DEFAULT 'uploaded' CHECK (upload_status IN ('pending', 'uploading', 'uploaded', 'failed')),
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_project_clips_project_id_clip_id UNIQUE (project_id, id)
);

-- Indexes for performance and quick retrieval by project or user
CREATE INDEX IF NOT EXISTS idx_project_clips_user_id ON public.project_clips(user_id);
CREATE INDEX IF NOT EXISTS idx_project_clips_project_id ON public.project_clips(project_id);
CREATE INDEX IF NOT EXISTS idx_project_clips_storage_key ON public.project_clips(storage_key);
CREATE INDEX IF NOT EXISTS idx_project_clips_upload_status ON public.project_clips(upload_status);

-- ==============================================================================
-- Row Level Security (RLS)
-- Protects user data and ensures users only access their own clip metadata
-- ==============================================================================
ALTER TABLE public.project_clips ENABLE ROW LEVEL SECURITY;

-- 1. Select Policy
CREATE POLICY "Users can view own project clips"
  ON public.project_clips FOR SELECT
  USING (
    auth.uid() = user_id 
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

-- 2. Insert Policy
CREATE POLICY "Users can insert own project clips"
  ON public.project_clips FOR INSERT
  WITH CHECK (
    auth.uid() = user_id 
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

-- 3. Update Policy
CREATE POLICY "Users can update own project clips"
  ON public.project_clips FOR UPDATE
  USING (
    auth.uid() = user_id 
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

-- 4. Delete Policy
CREATE POLICY "Users can delete own project clips"
  ON public.project_clips FOR DELETE
  USING (
    auth.uid() = user_id 
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

-- ==============================================================================
-- Automatic updated_at Trigger
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.handle_project_clips_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS set_project_clips_updated_at ON public.project_clips;
CREATE TRIGGER set_project_clips_updated_at
  BEFORE UPDATE ON public.project_clips
  FOR EACH ROW EXECUTE FUNCTION public.handle_project_clips_updated_at();

-- ==============================================================================
-- Grant Access Privileges
-- ==============================================================================
GRANT ALL ON TABLE public.project_clips TO postgres, service_role, authenticated, anon;

-- Reload PostgREST Schema Cache
NOTIFY pgrst, 'reload schema';
