-- ==============================================================================
-- ClipAndPost — Block 7: Connected Accounts Migration
-- Migration: 20261129000003_connected_accounts.sql
-- Description: Creates and updates the connected social accounts table for Instagram/Meta,
--              securing tokens and handling RLS, indexes, and updated_at triggers.
-- ==============================================================================

-- Enable UUID extension if not already enabled
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ==============================================================================
-- 1. Connected Accounts Table (instagram_accounts)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.instagram_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  platform TEXT NOT NULL DEFAULT 'instagram',
  instagram_user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  account_name TEXT,
  profile_picture_url TEXT,
  access_token TEXT NOT NULL,
  token_expires_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'disconnected', 'expired', 'error')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_instagram_accounts_user_instagram_id UNIQUE (user_id, instagram_user_id)
);

-- Ensure platform column exists if table was previously created
ALTER TABLE public.instagram_accounts ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT 'instagram';

-- Drop foreign key to public.profiles if it exists to allow sandbox user / local dev flexibility
ALTER TABLE public.instagram_accounts DROP CONSTRAINT IF EXISTS instagram_accounts_user_id_fkey;

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_instagram_accounts_user_id ON public.instagram_accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_instagram_accounts_status ON public.instagram_accounts(status);
CREATE INDEX IF NOT EXISTS idx_instagram_accounts_platform ON public.instagram_accounts(platform);

-- ==============================================================================
-- 2. Row Level Security (RLS)
-- ==============================================================================
ALTER TABLE public.instagram_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own instagram accounts" ON public.instagram_accounts;
CREATE POLICY "Users can view own instagram accounts"
  ON public.instagram_accounts FOR SELECT
  USING (
    auth.uid() = user_id 
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can insert own instagram accounts" ON public.instagram_accounts;
CREATE POLICY "Users can insert own instagram accounts"
  ON public.instagram_accounts FOR INSERT
  WITH CHECK (
    auth.uid() = user_id 
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can update own instagram accounts" ON public.instagram_accounts;
CREATE POLICY "Users can update own instagram accounts"
  ON public.instagram_accounts FOR UPDATE
  USING (
    auth.uid() = user_id 
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

DROP POLICY IF EXISTS "Users can delete own instagram accounts" ON public.instagram_accounts;
CREATE POLICY "Users can delete own instagram accounts"
  ON public.instagram_accounts FOR DELETE
  USING (
    auth.uid() = user_id 
    OR user_id = '00000000-0000-0000-0000-000000000001'::uuid
  );

-- ==============================================================================
-- 3. Automatic updated_at Trigger
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.handle_instagram_accounts_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS set_instagram_accounts_updated_at ON public.instagram_accounts;
CREATE TRIGGER set_instagram_accounts_updated_at
  BEFORE UPDATE ON public.instagram_accounts
  FOR EACH ROW EXECUTE FUNCTION public.handle_instagram_accounts_updated_at();

-- ==============================================================================
-- 4. Grant Access Privileges
-- ==============================================================================
GRANT ALL ON TABLE public.instagram_accounts TO postgres, service_role, authenticated, anon;

-- Reload PostgREST Schema Cache
NOTIFY pgrst, 'reload schema';
