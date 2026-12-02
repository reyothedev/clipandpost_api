-- ==============================================================================
-- ClipAndPost — Block 8: Instagram Publishing & Automated Scheduled Posting
-- Migration: 20261202000004_publishing.sql
-- Description: Extends schedules and schedule_entries for automated Reels
--              publishing, atomic job claiming, retries, and publishing history.
-- ==============================================================================

-- 1. Extend schedules.status to support 'paused'
ALTER TABLE public.schedules
  DROP CONSTRAINT IF EXISTS schedules_status_check;

ALTER TABLE public.schedules
  ADD CONSTRAINT schedules_status_check
  CHECK (status IN ('draft', 'scheduled', 'paused', 'completed', 'cancelled'));

-- 2. Extend schedule_entries with publishing & retry metadata
ALTER TABLE public.schedule_entries
  DROP CONSTRAINT IF EXISTS schedule_entries_status_check;

ALTER TABLE public.schedule_entries
  ADD CONSTRAINT schedule_entries_status_check
  CHECK (status IN ('pending', 'scheduled', 'processing', 'published', 'failed', 'retrying', 'cancelled'));

ALTER TABLE public.schedule_entries
  ADD COLUMN IF NOT EXISTS user_id UUID,
  ADD COLUMN IF NOT EXISTS project_id TEXT,
  ADD COLUMN IF NOT EXISTS instagram_account_id UUID REFERENCES public.instagram_accounts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS container_id TEXT,
  ADD COLUMN IF NOT EXISTS instagram_media_id TEXT,
  ADD COLUMN IF NOT EXISTS instagram_permalink TEXT,
  ADD COLUMN IF NOT EXISTS resolved_caption TEXT,
  ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_error_code TEXT,
  ADD COLUMN IF NOT EXISTS last_error_message TEXT,
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS locked_by TEXT;

-- Backfill user_id and project_id from parent schedules where missing
UPDATE public.schedule_entries se
SET
  user_id = s.user_id,
  project_id = s.project_id
FROM public.schedules s
WHERE se.schedule_id = s.id
  AND (se.user_id IS NULL OR se.project_id IS NULL);

-- 3. Indexes for worker polling, locking, and dashboard queries
CREATE INDEX IF NOT EXISTS idx_schedule_entries_due_poll
  ON public.schedule_entries(status, scheduled_at, next_retry_at);

CREATE INDEX IF NOT EXISTS idx_schedule_entries_user_status
  ON public.schedule_entries(user_id, status);

CREATE INDEX IF NOT EXISTS idx_schedule_entries_project_id
  ON public.schedule_entries(project_id);

CREATE INDEX IF NOT EXISTS idx_schedule_entries_locked_at
  ON public.schedule_entries(locked_at)
  WHERE status = 'processing';

-- 4. Atomic job claiming function (prevents duplicate publishing across workers)
-- Uses FOR UPDATE SKIP LOCKED so concurrent cron/worker invocations never claim the same row.
CREATE OR REPLACE FUNCTION public.claim_due_schedule_entries(
  p_worker_id TEXT,
  p_limit INTEGER DEFAULT 5
)
RETURNS SETOF public.schedule_entries
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_stale_lock TIMESTAMPTZ := v_now - INTERVAL '10 minutes';
BEGIN
  RETURN QUERY
  WITH candidate_ids AS (
    SELECT se.id
    FROM public.schedule_entries se
    INNER JOIN public.schedules s ON s.id = se.schedule_id
    WHERE s.status = 'scheduled'
      AND (
        (se.status IN ('pending', 'scheduled') AND se.scheduled_at <= v_now)
        OR (se.status = 'retrying' AND COALESCE(se.next_retry_at, se.scheduled_at) <= v_now)
        OR (se.status = 'processing' AND se.locked_at IS NOT NULL AND se.locked_at < v_stale_lock)
      )
      -- Enforce sequence order: do not claim a later clip if an earlier clip in the same schedule is still pending/processing/retrying
      AND NOT EXISTS (
        SELECT 1
        FROM public.schedule_entries prev
        WHERE prev.schedule_id = se.schedule_id
          AND prev.sequence < se.sequence
          AND prev.status IN ('pending', 'scheduled', 'processing', 'retrying')
      )
    ORDER BY se.scheduled_at ASC, se.sequence ASC
    LIMIT GREATEST(1, COALESCE(p_limit, 5))
    FOR UPDATE OF se SKIP LOCKED
  )
  UPDATE public.schedule_entries target
  SET
    status = 'processing',
    locked_at = v_now,
    locked_by = p_worker_id,
    updated_at = v_now
  FROM candidate_ids
  WHERE target.id = candidate_ids.id
  RETURNING target.*;
END;
$$;

GRANT EXECUTE ON FUNCTION public.claim_due_schedule_entries(TEXT, INTEGER) TO postgres, service_role, authenticated, anon;

-- Reload PostgREST Schema Cache
NOTIFY pgrst, 'reload schema';
