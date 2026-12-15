import crypto from 'crypto';
import { getSupabaseAdminClient as getSupabaseClient, isSupabaseConfigured } from '../../config/supabase.js';

const TABLE_NAME = 'dm_automations';
const REDIRECT_EVENTS_TABLE = 'dm_automation_redirect_events';

const isMissingTableError = (err) => {
  const msg = String(err?.message || '').toLowerCase();
  return err?.code === '42P01' || msg.includes('schema cache') || msg.includes('does not exist');
};

const formatDbError = (err, fallback) => {
  if (isMissingTableError(err)) {
    return "Database table 'dm_automations' is not initialized yet. Apply supabase/migrations/20261212000007_dm_automations.sql in Supabase.";
  }
  return err?.message || fallback;
};

async function attachRedirectAnalytics(client, automations) {
  if (!Array.isArray(automations) || automations.length === 0) return automations;
  const ids = automations.map((a) => a.id).filter(Boolean);
  if (ids.length === 0) return automations;

  const { data: events, error } = await client
    .from(REDIRECT_EVENTS_TABLE)
    .select('automation_id, event_type')
    .in('automation_id', ids);

  if (error) {
    if (isMissingTableError(error)) {
      return automations.map((a) => ({
        ...a,
        redirect_analytics: { promotionalVisits: 0, accessClicks: 0, hasEvents: false },
      }));
    }
    throw new Error(formatDbError(error, 'Failed to load automation redirect analytics.'));
  }

  const statsMap = new Map();
  for (const ev of events || []) {
    const cur = statsMap.get(ev.automation_id) || { promotionalVisits: 0, accessClicks: 0 };
    if (ev.event_type === 'redirect_visit') cur.promotionalVisits += 1;
    if (ev.event_type === 'destination_click') cur.accessClicks += 1;
    statsMap.set(ev.automation_id, cur);
  }

  return automations.map((a) => {
    const s = statsMap.get(a.id) || { promotionalVisits: 0, accessClicks: 0 };
    return {
      ...a,
      redirect_analytics: {
        promotionalVisits: s.promotionalVisits,
        accessClicks: s.accessClicks,
        hasEvents: s.promotionalVisits > 0 || s.accessClicks > 0,
      },
    };
  });
}

export async function ensureAutomationPublicToken(automation) {
  if (!automation || typeof automation !== 'object') return null;
  const existing = automation.public_token || automation.publicToken;
  if (typeof existing === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) {
    return existing;
  }
  if (!isSupabaseConfigured() || !automation.id) return null;

  const nextToken = crypto.randomBytes(16).toString('base64url');
  const { error } = await getSupabaseClient()
    .from(TABLE_NAME)
    .update({ public_token: nextToken })
    .eq('id', automation.id);

  if (error) return null;
  automation.public_token = nextToken;
  return nextToken;
}

export const listAutomationsByUser = async (userId) => {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase credentials are not configured.');
  }

  const client = getSupabaseClient();
  const { data, error } = await client
    .from(TABLE_NAME)
    .select('*')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });

  if (error) {
    throw new Error(formatDbError(error, 'Failed to fetch DM automations.'));
  }

  return attachRedirectAnalytics(client, data || []);
};

export const getAutomationById = async (id, userId) => {
  if (!isSupabaseConfigured() || !id) return null;

  const client = getSupabaseClient();
  const { data, error } = await client
    .from(TABLE_NAME)
    .select('*')
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    throw new Error(formatDbError(error, 'Failed to fetch DM automation.'));
  }

  if (!data) return null;
  const [withAnalytics] = await attachRedirectAnalytics(client, [data]);
  return withAnalytics;
};

export const createAutomationRecord = async (record) => {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase credentials are not configured.');
  }

  const client = getSupabaseClient();
  const { data, error } = await client
    .from(TABLE_NAME)
    .insert(record)
    .select()
    .single();

  if (error) {
    throw new Error(formatDbError(error, 'Failed to save DM automation.'));
  }

  const [withAnalytics] = await attachRedirectAnalytics(client, [data]);
  return withAnalytics;
};

export const updateAutomationRecord = async (id, userId, updates) => {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase credentials are not configured.');
  }

  const client = getSupabaseClient();
  const { data, error } = await client
    .from(TABLE_NAME)
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', userId)
    .select()
    .maybeSingle();

  if (error) {
    throw new Error(formatDbError(error, 'Failed to update DM automation.'));
  }

  if (!data) return null;
  const [withAnalytics] = await attachRedirectAnalytics(client, [data]);
  return withAnalytics;
};

export const deleteAutomationRecord = async (id, userId) => {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase credentials are not configured.');
  }

  const { error } = await getSupabaseClient()
    .from(TABLE_NAME)
    .delete()
    .eq('id', id)
    .eq('user_id', userId);

  if (error) {
    throw new Error(formatDbError(error, 'Failed to delete DM automation.'));
  }

  return true;
};
