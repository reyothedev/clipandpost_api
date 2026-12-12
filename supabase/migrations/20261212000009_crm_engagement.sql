-- ==============================================================================
-- ClipAndPost — Creator Mini-CRM (Contacts, Coupons, & DM Engagement Logs)
-- Migration: 20261212000009_crm_engagement.sql
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Extend follow_gate_verifications for DM email capture & single-use coupons
DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  SELECT conname INTO constraint_name
  FROM pg_constraint
  WHERE conrelid = 'public.follow_gate_verifications'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%status IN%';
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.follow_gate_verifications DROP CONSTRAINT %I', constraint_name);
  END IF;
END $$;

ALTER TABLE public.follow_gate_verifications
  DROP CONSTRAINT IF EXISTS follow_gate_verifications_status_check;

ALTER TABLE public.follow_gate_verifications
  ADD CONSTRAINT follow_gate_verifications_status_check
  CHECK (status IN ('pending', 'awaiting_email', 'completed', 'expired', 'error'));

ALTER TABLE public.follow_gate_verifications
  ADD COLUMN IF NOT EXISTS captured_email TEXT,
  ADD COLUMN IF NOT EXISTS claimed_coupon_code TEXT;

-- 2. Audience Contacts (Mini-CRM per Instagram user interacted with)
CREATE TABLE IF NOT EXISTS public.audience_contacts (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL,
  instagram_account_id TEXT NOT NULL,
  ig_scoped_user_id TEXT NOT NULL,
  ig_username TEXT,
  full_name TEXT,
  email TEXT,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  follow_gate_status TEXT NOT NULL DEFAULT 'interacted'
    CHECK (follow_gate_status IN ('interacted', 'pending_follow', 'awaiting_email', 'converted_follower', 'expired')),
  last_automation_id TEXT,
  last_automation_name TEXT,
  last_coupon_code TEXT,
  interactions_count INTEGER NOT NULL DEFAULT 1 CHECK (interactions_count >= 0),
  last_interaction_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_audience_contacts_user_ig UNIQUE (user_id, instagram_account_id, ig_scoped_user_id)
);

CREATE INDEX IF NOT EXISTS idx_audience_contacts_user_id ON public.audience_contacts(user_id);
CREATE INDEX IF NOT EXISTS idx_audience_contacts_funnel ON public.audience_contacts(follow_gate_status);
CREATE INDEX IF NOT EXISTS idx_audience_contacts_last_interaction ON public.audience_contacts(last_interaction_at DESC);

ALTER TABLE public.audience_contacts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own contacts" ON public.audience_contacts;
CREATE POLICY "Users can view own contacts"
  ON public.audience_contacts FOR SELECT
  USING (auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid);

DROP POLICY IF EXISTS "Users can insert own contacts" ON public.audience_contacts;
CREATE POLICY "Users can insert own contacts"
  ON public.audience_contacts FOR INSERT
  WITH CHECK (auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid);

DROP POLICY IF EXISTS "Users can update own contacts" ON public.audience_contacts;
CREATE POLICY "Users can update own contacts"
  ON public.audience_contacts FOR UPDATE
  USING (auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid);

DROP POLICY IF EXISTS "Users can delete own contacts" ON public.audience_contacts;
CREATE POLICY "Users can delete own contacts"
  ON public.audience_contacts FOR DELETE
  USING (auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid);

-- 3. Single-use Discount / Coupon Codes per automation
CREATE TABLE IF NOT EXISTS public.automation_coupon_codes (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES public.dm_automations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'assigned')),
  assigned_to_ig_user_id TEXT,
  assigned_to_username TEXT,
  assigned_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_automation_coupon_code UNIQUE (automation_id, code)
);

CREATE INDEX IF NOT EXISTS idx_coupon_codes_auto_status ON public.automation_coupon_codes(automation_id, status);
CREATE INDEX IF NOT EXISTS idx_coupon_codes_assignee ON public.automation_coupon_codes(automation_id, assigned_to_ig_user_id);

ALTER TABLE public.automation_coupon_codes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage own coupons" ON public.automation_coupon_codes;
CREATE POLICY "Users can manage own coupons"
  ON public.automation_coupon_codes FOR ALL
  USING (auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid)
  WITH CHECK (auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid);

-- 4. Conversation Activity Events / Stored DM Transcript Cache
CREATE TABLE IF NOT EXISTS public.dm_conversation_events (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL,
  instagram_account_id TEXT NOT NULL,
  ig_scoped_user_id TEXT NOT NULL,
  ig_username TEXT,
  automation_id TEXT,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound', 'system')),
  event_type TEXT NOT NULL DEFAULT 'message',
  message_text TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_dm_events_user_ig ON public.dm_conversation_events(user_id, ig_scoped_user_id, created_at DESC);

ALTER TABLE public.dm_conversation_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own dm events" ON public.dm_conversation_events;
CREATE POLICY "Users can view own dm events"
  ON public.dm_conversation_events FOR ALL
  USING (auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid)
  WITH CHECK (auth.uid() = user_id OR user_id = '00000000-0000-0000-0000-000000000001'::uuid);

GRANT ALL ON TABLE public.audience_contacts TO postgres, service_role, authenticated, anon;
GRANT ALL ON TABLE public.automation_coupon_codes TO postgres, service_role, authenticated, anon;
GRANT ALL ON TABLE public.dm_conversation_events TO postgres, service_role, authenticated, anon;
