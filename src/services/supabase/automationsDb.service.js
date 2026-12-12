import { getSupabaseAdminClient as getSupabaseClient, isSupabaseConfigured } from '../../config/supabase.js';

const TABLE_NAME = 'dm_automations';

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

export const listAutomationsByUser = async (userId) => {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase credentials are not configured.');
  }

  const { data, error } = await getSupabaseClient()
    .from(TABLE_NAME)
    .select('*')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });

  if (error) {
    throw new Error(formatDbError(error, 'Failed to fetch DM automations.'));
  }

  return data || [];
};

export const getAutomationById = async (id, userId) => {
  if (!isSupabaseConfigured() || !id) return null;

  const { data, error } = await getSupabaseClient()
    .from(TABLE_NAME)
    .select('*')
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    throw new Error(formatDbError(error, 'Failed to fetch DM automation.'));
  }

  return data || null;
};

export const createAutomationRecord = async (record) => {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase credentials are not configured.');
  }

  const { data, error } = await getSupabaseClient()
    .from(TABLE_NAME)
    .insert(record)
    .select()
    .single();

  if (error) {
    throw new Error(formatDbError(error, 'Failed to save DM automation.'));
  }

  return data;
};

export const updateAutomationRecord = async (id, userId, updates) => {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase credentials are not configured.');
  }

  const { data, error } = await getSupabaseClient()
    .from(TABLE_NAME)
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', userId)
    .select()
    .maybeSingle();

  if (error) {
    throw new Error(formatDbError(error, 'Failed to update DM automation.'));
  }

  return data || null;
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
