-- ==============================================================================
-- ClipAndPost — Follow-to-Continue Verification State Migration
-- Migration: 20261212000008_follow_gate_verifications.sql
-- Description: Stores per-user, per-automation follower verification state to
--              prevent duplicate link delivery and track retries / expirations.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS public.follow_gate_verifications (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES public.dm_automations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  instagram_account_id TEXT NOT NULL,
  ig_scoped_user_id TEXT NOT NULL,
  ig_username TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'expired', 'error')),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  last_checked_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  last_error_code TEXT,
  last_error_message TEXT,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_follow_gate_automation_ig_user UNIQUE (automation_id, ig_scoped_user_id)
);

CREATE INDEX IF NOT EXISTS idx_fg_verifications_automation_id ON public.follow_gate_verifications(automation_id);
CREATE INDEX IF NOT EXISTS idx_fg_verifications_ig_user ON public.follow_gate_verifications(ig_scoped_user_id);
CREATE INDEX IF NOT EXISTS idx_fg_verifications_status ON public.follow_gate_verifications(status);

ALTER TABLE public.follow_gate_verifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own follow gate verifications" ON public.follow_gate_verifications;
CREATE POLICY "Users can view own follow gate verifications"
  ON public.follow_gate_verifications FOR SELECT
  USING (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can insert own follow gate verifications" ON public.follow_gate_verifications;
CREATE POLICY "Users can insert own follow gate verifications"
  ON public.follow_gate_verifications FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can update own follow gate verifications" ON public.follow_gate_verifications;
CREATE POLICY "Users can update own follow gate verifications"
  ON public.follow_gate_verifications FOR UPDATE
  USING (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can delete own follow gate verifications" ON public.follow_gate_verifications;
CREATE POLICY "Users can delete own follow gate verifications"
  ON public.follow_gate_verifications FOR DELETE
  USING (
    auth.uid() = user_id
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

CREATE OR REPLACE FUNCTION public.handle_follow_gate_verifications_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS set_follow_gate_verifications_updated_at ON public.follow_gate_verifications;
CREATE TRIGGER set_follow_gate_verifications_updated_at
  BEFORE UPDATE ON public.follow_gate_verifications
  FOR EACH ROW EXECUTE FUNCTION public.handle_follow_gate_verifications_updated_at();

GRANT ALL ON TABLE public.follow_gate_verifications TO postgres, service_role, authenticated, anon;

NOTIFY pgrst, 'reload schema';
