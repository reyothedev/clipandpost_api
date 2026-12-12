-- ==============================================================================
-- ClipAndPost — Block 11: Strict Sequential Publishing & Schedule Recalculation
-- Migration: 20261202000006_sequential_publishing.sql
-- Description: Adds 'blocked' status, strict sequential blocking in
--              claim_due_schedule_entries, and atomic schedule recalculation RPC.
-- ==============================================================================

-- 1. Extend schedule_entries.status to include 'blocked'
ALTER TABLE public.schedule_entries
  DROP CONSTRAINT IF EXISTS schedule_entries_status_check;

ALTER TABLE public.schedule_entries
  ADD CONSTRAINT schedule_entries_status_check
  CHECK (status IN ('pending', 'scheduled', 'processing', 'published', 'failed', 'retrying', 'cancelled', 'blocked'));

-- 2. Update claim_due_schedule_entries to enforce strict sequential blocking
--    and one active processing operation per project/schedule.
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
        OR (se.status = 'processing' AND se.container_id IS NULL AND se.locked_at IS NOT NULL AND se.locked_at < v_stale_lock)
      )
      -- One active publishing operation per schedule
      AND NOT EXISTS (
        SELECT 1
        FROM public.schedule_entries active
        WHERE active.schedule_id = se.schedule_id
          AND active.status = 'processing'
      )
      -- Strict sequential rule: no earlier clip may be unpublished (except cancelled)
      AND NOT EXISTS (
        SELECT 1
        FROM public.schedule_entries prev
        WHERE prev.schedule_id = se.schedule_id
          AND prev.sequence < se.sequence
          AND prev.status IN ('pending', 'scheduled', 'processing', 'retrying', 'failed', 'blocked')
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

-- 3. Atomic schedule recalculation RPC
--    Recalculates all subsequent pending/scheduled/blocked/retrying entries
--    using: nextScheduledAt = p_reference_time + (step * configuredInterval)
--    Never modifies already-published or cancelled entries.
CREATE OR REPLACE FUNCTION public.recalculate_subsequent_schedule_entries(
  p_schedule_id TEXT,
  p_after_sequence INTEGER,
  p_reference_time TIMESTAMPTZ
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_interval_val INTEGER;
  v_interval_unit TEXT;
  v_step_interval INTERVAL;
  v_rec RECORD;
  v_step INTEGER := 0;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  SELECT interval_value, interval_unit
  INTO v_interval_val, v_interval_unit
  FROM public.schedules
  WHERE id = p_schedule_id;

  IF v_interval_val IS NULL OR v_interval_unit IS NULL THEN
    RETURN;
  END IF;

  IF v_interval_unit = 'minutes' THEN
    v_step_interval := make_interval(mins => v_interval_val);
  ELSIF v_interval_unit = 'days' THEN
    v_step_interval := make_interval(days => v_interval_val);
  ELSE
    v_step_interval := make_interval(hours => v_interval_val);
  END IF;

  FOR v_rec IN
    SELECT id, status
    FROM public.schedule_entries
    WHERE schedule_id = p_schedule_id
      AND sequence > p_after_sequence
      AND status IN ('pending', 'scheduled', 'blocked', 'retrying')
    ORDER BY sequence ASC
    FOR UPDATE
  LOOP
    v_step := v_step + 1;
    UPDATE public.schedule_entries
    SET
      scheduled_at = p_reference_time + (v_step * v_step_interval),
      status = CASE WHEN status = 'blocked' THEN 'scheduled' ELSE status END,
      updated_at = v_now
    WHERE id = v_rec.id;
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION public.recalculate_subsequent_schedule_entries(TEXT, INTEGER, TIMESTAMPTZ) TO postgres, service_role, authenticated, anon;

NOTIFY pgrst, 'reload schema';
