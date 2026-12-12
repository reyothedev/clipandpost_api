import crypto from 'crypto';
import { getSupabaseAdminClient as getSupabaseClient, isSupabaseConfigured } from '../../config/supabase.js';

const VERIFICATIONS_TABLE = 'follow_gate_verifications';
const AUTOMATIONS_TABLE = 'dm_automations';

export async function getVerificationRecord(automationId, igScopedUserId) {
  if (!isSupabaseConfigured() || !automationId || !igScopedUserId) return null;
  const { data, error } = await getSupabaseClient()
    .from(VERIFICATIONS_TABLE)
    .select('*')
    .eq('automation_id', automationId)
    .eq('ig_scoped_user_id', String(igScopedUserId))
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to fetch follow gate verification state: ${error.message}`);
  }
  return data || null;
}

export async function findLatestPendingVerificationForUser(instagramAccountId, igScopedUserId) {
  if (!isSupabaseConfigured() || !instagramAccountId || !igScopedUserId) return null;
  const { data, error } = await getSupabaseClient()
    .from(VERIFICATIONS_TABLE)
    .select('*')
    .eq('instagram_account_id', String(instagramAccountId))
    .eq('ig_scoped_user_id', String(igScopedUserId))
    .in('status', ['pending', 'awaiting_email'])
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to query pending follow gate verification: ${error.message}`);
  }
  return data || null;
}

export async function upsertVerificationRecord({
  automationId,
  userId,
  instagramAccountId,
  igScopedUserId,
  igUsername = null,
  status = 'pending',
  retryCount = 0,
  lastCheckedAt = null,
  verifiedAt = null,
  deliveredAt = null,
  capturedEmail = null,
  claimedCouponCode = null,
  lastErrorCode = null,
  lastErrorMessage = null,
  expiresAt = null,
}) {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase credentials are not configured.');
  }

  const now = new Date().toISOString();
  const payload = {
    id: `fgv_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    automation_id: automationId,
    user_id: userId,
    instagram_account_id: String(instagramAccountId || ''),
    ig_scoped_user_id: String(igScopedUserId),
    ig_username: igUsername,
    status,
    retry_count: retryCount,
    last_checked_at: lastCheckedAt,
    verified_at: verifiedAt,
    delivered_at: deliveredAt,
    captured_email: capturedEmail,
    claimed_coupon_code: claimedCouponCode,
    last_error_code: lastErrorCode,
    last_error_message: lastErrorMessage,
    expires_at: expiresAt,
    updated_at: now,
  };

  const { data, error } = await getSupabaseClient()
    .from(VERIFICATIONS_TABLE)
    .upsert(payload, { onConflict: 'automation_id,ig_scoped_user_id' })
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to save follow gate verification state: ${error.message}`);
  }
  return data;
}

export async function findActiveAutomationsByTrigger(instagramAccountId, triggerType) {
  if (!isSupabaseConfigured() || !instagramAccountId || !triggerType) return [];
  const { data, error } = await getSupabaseClient()
    .from(AUTOMATIONS_TABLE)
    .select('*')
    .eq('instagram_account_id', String(instagramAccountId))
    .eq('trigger_type', triggerType)
    .eq('status', 'active');

  if (error) {
    throw new Error(`Failed to query active ${triggerType} automations: ${error.message}`);
  }

  return data || [];
}

export async function findActiveFollowGateCommentAutomations(instagramAccountId) {
  const rows = await findActiveAutomationsByTrigger(instagramAccountId, 'comment_post');
  return rows.filter((row) => Boolean(row?.trigger_config?.followGate?.enabled));
}

export async function getAutomationByIdForWebhook(automationId) {
  if (!isSupabaseConfigured() || !automationId) return null;
  const { data, error } = await getSupabaseClient()
    .from(AUTOMATIONS_TABLE)
    .select('*')
    .eq('id', automationId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to fetch automation for webhook: ${error.message}`);
  }
  return data || null;
}
