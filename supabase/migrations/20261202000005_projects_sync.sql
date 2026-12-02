-- ==============================================================================
-- ClipAndPost — Block 9: Projects Cloud Sync & Cascade Migration
-- Migration: 20261202000005_projects_sync.sql
-- Description: Ensures public.projects supports string project IDs (e.g. proj_...),
--              sandbox user IDs, RLS policies, table grants, and ON DELETE CASCADE
--              from project_clips and schedules to public.projects(id).
-- ==============================================================================

ALTER TABLE IF EXISTS public.source_videos DROP CONSTRAINT IF EXISTS source_videos_project_id_fkey;
ALTER TABLE IF EXISTS public.clips DROP CONSTRAINT IF EXISTS clips_project_id_fkey;
ALTER TABLE IF EXISTS public.schedules DROP CONSTRAINT IF EXISTS schedules_project_id_fkey;
ALTER TABLE IF EXISTS public.project_clips DROP CONSTRAINT IF EXISTS project_clips_project_id_fkey;

ALTER TABLE public.projects DROP CONSTRAINT IF EXISTS projects_user_id_fkey;
ALTER TABLE public.projects ALTER COLUMN id TYPE TEXT USING id::TEXT;

ALTER TABLE IF EXISTS public.source_videos ALTER COLUMN project_id TYPE TEXT USING project_id::TEXT;

-- Remove any orphaned clips/schedules whose project_id no longer exists in public.projects
DELETE FROM public.project_clips pc
WHERE NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.id = pc.project_id);

DELETE FROM public.schedules s
WHERE NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.id = s.project_id);

-- Enforce ON DELETE CASCADE so deleting a project also deletes its clips & schedules
ALTER TABLE public.project_clips
  ADD CONSTRAINT project_clips_project_id_fkey
  FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

ALTER TABLE public.schedules
  ADD CONSTRAINT schedules_project_id_fkey
  FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

-- RLS policies (matching project_clips, schedules, and instagram_accounts)
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own projects" ON public.projects;
CREATE POLICY "Users can view own projects"
  ON public.projects FOR SELECT
  USING (auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid);

DROP POLICY IF EXISTS "Users can insert own projects" ON public.projects;
CREATE POLICY "Users can insert own projects"
  ON public.projects FOR INSERT
  WITH CHECK (auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid);

DROP POLICY IF EXISTS "Users can update own projects" ON public.projects;
CREATE POLICY "Users can update own projects"
  ON public.projects FOR UPDATE
  USING (auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid);

DROP POLICY IF EXISTS "Users can delete own projects" ON public.projects;
CREATE POLICY "Users can delete own projects"
  ON public.projects FOR DELETE
  USING (auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid);

GRANT ALL ON TABLE public.projects TO postgres, service_role, authenticated, anon;

NOTIFY pgrst, 'reload schema';
