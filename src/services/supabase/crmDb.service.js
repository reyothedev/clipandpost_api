import crypto from 'crypto';
import { getSupabaseAdminClient as getSupabaseClient, isSupabaseConfigured } from '../../config/supabase.js';

const CONTACTS_TABLE = 'audience_contacts';
const COUPONS_TABLE = 'automation_coupon_codes';
const EVENTS_TABLE = 'dm_conversation_events';
const VERIFICATIONS_TABLE = 'follow_gate_verifications';

const normalizeTag = (tag) =>
  String(tag || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '');

export function mergeUniqueTags(existingTags = [], incomingTags = []) {
  const set = new Set();
  for (const t of [...(Array.isArray(existingTags) ? existingTags : []), ...(Array.isArray(incomingTags) ? incomingTags : [])]) {
    const clean = normalizeTag(t);
    if (clean) set.add(clean);
  }
  return Array.from(set);
}

/**
 * Creates or updates a Creator Mini-CRM contact row, merging auto-tags safely
 * and incrementing interaction counts when `incrementInteraction` is true.
 */
export async function upsertAudienceContact({
  userId,
  instagramAccountId,
  igScopedUserId,
  igUsername = null,
  fullName = null,
  email = null,
  addTags = [],
  followGateStatus = null,
  automationId = null,
  automationName = null,
  couponCode = null,
  incrementInteraction = true,
}) {
  if (!isSupabaseConfigured() || !userId || !instagramAccountId || !igScopedUserId) {
    return null;
  }

  const sb = getSupabaseClient();
  const { data: existing, error: fetchErr } = await sb
    .from(CONTACTS_TABLE)
    .select('*')
    .eq('user_id', userId)
    .eq('instagram_account_id', String(instagramAccountId))
    .eq('ig_scoped_user_id', String(igScopedUserId))
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed to fetch contact: ${fetchErr.message}`);
  }

  const now = new Date().toISOString();
  const mergedTags = mergeUniqueTags(existing?.tags || [], addTags);

  const payload = {
    id: existing?.id || `cnt_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    user_id: userId,
    instagram_account_id: String(instagramAccountId),
    ig_scoped_user_id: String(igScopedUserId),
    ig_username: igUsername || existing?.ig_username || null,
    full_name: fullName || existing?.full_name || null,
    email: email || existing?.email || null,
    tags: mergedTags,
    follow_gate_status: followGateStatus || existing?.follow_gate_status || 'interacted',
    last_automation_id: automationId || existing?.last_automation_id || null,
    last_automation_name: automationName || existing?.last_automation_name || null,
    last_coupon_code: couponCode || existing?.last_coupon_code || null,
    interactions_count: existing
      ? existing.interactions_count + (incrementInteraction ? 1 : 0)
      : 1,
    last_interaction_at: now,
    updated_at: now,
  };

  const { data, error } = await sb
    .from(CONTACTS_TABLE)
    .upsert(payload, { onConflict: 'user_id,instagram_account_id,ig_scoped_user_id' })
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to upsert contact: ${error.message}`);
  }
  return data;
}

export async function listAudienceContacts({ userId, instagramAccountId = '', funnel = 'all', tag = '', search = '' }) {
  if (!isSupabaseConfigured() || !userId) return [];
  const sb = getSupabaseClient();
  const cleanAccountId = instagramAccountId && instagramAccountId !== 'all' ? String(instagramAccountId) : '';

  let query = sb
    .from(CONTACTS_TABLE)
    .select('*')
    .eq('user_id', userId)
    .order('last_interaction_at', { ascending: false });

  if (cleanAccountId) {
    query = query.eq('instagram_account_id', cleanAccountId);
  }

  if (funnel && funnel !== 'all' && funnel !== 'with_email') {
    query = query.eq('follow_gate_status', funnel);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(`Failed to list contacts: ${error.message}`);
  }

  let rows = data || [];

  // Also backfill any follow_gate_verifications missing from audience_contacts
  let verifQuery = sb
    .from(VERIFICATIONS_TABLE)
    .select('*')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });
  if (cleanAccountId) {
    verifQuery = verifQuery.eq('instagram_account_id', cleanAccountId);
  }
  const { data: verifications } = await verifQuery;

  if (Array.isArray(verifications) && verifications.length > 0) {
    const knownKeys = new Set(rows.map((r) => `${r.instagram_account_id}:${r.ig_scoped_user_id}`));
    for (const v of verifications) {
      const key = `${v.instagram_account_id}:${v.ig_scoped_user_id}`;
      if (knownKeys.has(key)) continue;
      knownKeys.add(key);
      const mappedStatus =
        v.status === 'completed'
          ? 'converted_follower'
          : v.status === 'awaiting_email'
          ? 'awaiting_email'
          : v.status === 'expired'
          ? 'expired'
          : 'pending_follow';
      const synced = await upsertAudienceContact({
        userId,
        instagramAccountId: v.instagram_account_id,
        igScopedUserId: v.ig_scoped_user_id,
        igUsername: v.ig_username,
        email: v.captured_email || null,
        couponCode: v.claimed_coupon_code || null,
        addTags: [
          v.status === 'completed' ? 'converted-via-follow-gate' : 'awaiting-follow-gate',
        ],
        followGateStatus: mappedStatus,
        automationId: v.automation_id,
        incrementInteraction: false,
      }).catch(() => null);
      if (synced) rows.push(synced);
    }
  }

  if (funnel === 'with_email') {
    rows = rows.filter((r) => Boolean(r.email));
  } else if (funnel && funnel !== 'all') {
    rows = rows.filter((r) => r.follow_gate_status === funnel);
  }

  if (tag) {
    const cleanTag = normalizeTag(tag);
    rows = rows.filter((r) => Array.isArray(r.tags) && r.tags.includes(cleanTag));
  }

  if (search) {
    const q = search.trim().toLowerCase();
    rows = rows.filter(
      (r) =>
        String(r.ig_username || '').toLowerCase().includes(q) ||
        String(r.email || '').toLowerCase().includes(q) ||
        String(r.last_coupon_code || '').toLowerCase().includes(q) ||
        String(r.last_automation_name || '').toLowerCase().includes(q) ||
        (Array.isArray(r.tags) && r.tags.some((t) => t.includes(q)))
    );
  }

  return rows;
}

export async function updateContactTags(contactId, userId, tags) {
  if (!isSupabaseConfigured()) throw new Error('Supabase credentials are not configured.');
  const cleanTags = mergeUniqueTags([], tags);
  const { data, error } = await getSupabaseClient()
    .from(CONTACTS_TABLE)
    .update({ tags: cleanTags, updated_at: new Date().toISOString() })
    .eq('id', contactId)
    .eq('user_id', userId)
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to update contact tags: ${error.message}`);
  }
  return data;
}

/**
 * Syncs configured coupon pool codes for an automation without removing already assigned codes.
 */
export async function syncAutomationCouponCodes({ automationId, userId, codes = [] }) {
  if (!isSupabaseConfigured() || !automationId || !userId) return { total: 0, available: 0, assigned: 0 };
  const sb = getSupabaseClient();

  const normalizedCodes = Array.from(
    new Set(
      (Array.isArray(codes) ? codes : [])
        .map((c) => String(c || '').trim())
        .filter(Boolean)
    )
  );

  const { data: existingRows, error: fetchErr } = await sb
    .from(COUPONS_TABLE)
    .select('*')
    .eq('automation_id', automationId);

  if (fetchErr) {
    throw new Error(`Failed to load coupon pool: ${fetchErr.message}`);
  }

  const existingByCode = new Map((existingRows || []).map((r) => [r.code, r]));

  // Insert new codes
  const toInsert = normalizedCodes
    .filter((code) => !existingByCode.has(code))
    .map((code) => ({
      id: `cpn_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      automation_id: automationId,
      user_id: userId,
      code,
      status: 'available',
    }));

  if (toInsert.length > 0) {
    const { error: insErr } = await sb.from(COUPONS_TABLE).insert(toInsert);
    if (insErr) throw new Error(`Failed to save coupon codes: ${insErr.message}`);
  }

  // Delete removed *available* codes (preserve assigned audit history)
  const targetSet = new Set(normalizedCodes);
  const toDeleteIds = (existingRows || [])
    .filter((r) => r.status === 'available' && !targetSet.has(r.code))
    .map((r) => r.id);

  if (toDeleteIds.length > 0) {
    await sb.from(COUPONS_TABLE).delete().in('id', toDeleteIds);
  }

  return getCouponPoolSummary(automationId);
}

export async function getCouponPoolSummary(automationId) {
  if (!isSupabaseConfigured() || !automationId) return { total: 0, available: 0, assigned: 0 };
  const { data, error } = await getSupabaseClient()
    .from(COUPONS_TABLE)
    .select('status')
    .eq('automation_id', automationId);

  if (error) return { total: 0, available: 0, assigned: 0 };
  const rows = data || [];
  const assigned = rows.filter((r) => r.status === 'assigned').length;
  return { total: rows.length, available: rows.length - assigned, assigned };
}

/**
 * Atomically claims a single-use discount code for a user on an automation.
 * Idempotent: returns the user's existing claimed code if already assigned.
 */
export async function claimSingleUseCouponCode({ automationId, igScopedUserId, igUsername = null }) {
  if (!isSupabaseConfigured() || !automationId || !igScopedUserId) return null;
  const sb = getSupabaseClient();

  const { data: existing } = await sb
    .from(COUPONS_TABLE)
    .select('*')
    .eq('automation_id', automationId)
    .eq('assigned_to_ig_user_id', String(igScopedUserId))
    .maybeSingle();

  if (existing?.code) return existing.code;

  const { data: available } = await sb
    .from(COUPONS_TABLE)
    .select('*')
    .eq('automation_id', automationId)
    .eq('status', 'available')
    .order('created_at', { ascending: true })
    .limit(5);

  for (const candidate of available || []) {
    const { data: claimed } = await sb
      .from(COUPONS_TABLE)
      .update({
        status: 'assigned',
        assigned_to_ig_user_id: String(igScopedUserId),
        assigned_to_username: igUsername || null,
        assigned_at: new Date().toISOString(),
      })
      .eq('id', candidate.id)
      .eq('status', 'available')
      .select()
      .maybeSingle();

    if (claimed?.code) return claimed.code;
  }

  return null;
}

export async function recordDmConversationEvent({
  userId,
  instagramAccountId,
  igScopedUserId,
  igUsername = null,
  automationId = null,
  direction = 'system',
  eventType = 'message',
  messageText = '',
  metadata = {},
}) {
  if (!isSupabaseConfigured() || !userId || !instagramAccountId || !igScopedUserId) return null;
  try {
    const payload = {
      id: `dme_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      user_id: userId,
      instagram_account_id: String(instagramAccountId),
      ig_scoped_user_id: String(igScopedUserId),
      ig_username: igUsername,
      automation_id: automationId,
      direction,
      event_type: eventType,
      message_text: String(messageText || '').slice(0, 2000),
      metadata: metadata && typeof metadata === 'object' ? metadata : {},
    };
    const { data } = await getSupabaseClient()
      .from(EVENTS_TABLE)
      .insert(payload)
      .select()
      .single();
    return data;
  } catch (err) {
    console.warn('[CRM] Non-fatal DM event log error:', err.message);
    return null;
  }
}

export async function listDmEventsForUser(userId, igScopedUserId = null, instagramAccountId = '') {
  if (!isSupabaseConfigured() || !userId) return [];
  let query = getSupabaseClient()
    .from(EVENTS_TABLE)
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .limit(200);

  if (instagramAccountId) {
    query = query.eq('instagram_account_id', String(instagramAccountId));
  }
  if (igScopedUserId) {
    query = query.eq('ig_scoped_user_id', String(igScopedUserId));
  }

  const { data, error } = await query;
  if (error) return [];
  return data || [];
}
