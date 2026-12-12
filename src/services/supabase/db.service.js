import { getSupabaseAdminClient as getSupabaseClient, isSupabaseConfigured } from '../../config/supabase.js';
import { encryptToken, decryptToken } from '../encryption/tokenCrypto.service.js';
import { DEFAULT_SANDBOX_USER_ID } from '../../middleware/auth.middleware.js';

export const persistProject = async (projectData) => {
  const {
    id,
    userId,
    name,
    description = '',
    status = 'draft',
    clipDurationSeconds = 60
  } = projectData;

  if (!id || !userId || !name) {
    throw new Error('Project ID, User ID, and name are required.');
  }
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase credentials are not configured.');
  }

  const now = new Date().toISOString();
  const { data, error } = await getSupabaseClient()
    .from('projects')
    .upsert(
      {
        id,
        user_id: userId,
        name: String(name).trim(),
        description: description || '',
        status,
        clip_duration_seconds: Number(clipDurationSeconds) || 60,
        updated_at: now
      },
      { onConflict: 'id' }
    )
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to save project in Supabase: ${error.message}`);
  }
  return { success: true, project: data };
};

export const fetchProjects = async (userId = null) => {
  if (!isSupabaseConfigured()) return [];
  try {
    let query = getSupabaseClient()
      .from('projects')
      .select('*')
      .order('created_at', { ascending: false });
    if (userId) query = query.eq('user_id', userId);
    const { data, error } = await query;
    return error ? [] : data || [];
  } catch {
    return [];
  }
};

export const fetchProjectById = async (projectId, userId = null) => {
  if (!isSupabaseConfigured() || !projectId) return null;
  try {
    let query = getSupabaseClient().from('projects').select('*').eq('id', projectId);
    if (userId) query = query.eq('user_id', userId);
    const { data, error } = await query.maybeSingle();
    return error ? null : data;
  } catch {
    return null;
  }
};

export const deleteProjectById = async (projectId, userId = null) => {
  if (!isSupabaseConfigured() || !projectId) return { success: true };
  try {
    let query = getSupabaseClient().from('projects').delete().eq('id', projectId);
    if (userId) query = query.eq('user_id', userId);
    const { error } = await query;
    return error ? { success: false, error: error.message } : { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
};

export const persistClipMetadata = async (metadata) => {
  const {
    id,
    userId,
    projectId,
    clipName,
    storageKey,
    fileSize,
    duration,
    mimeType = 'video/mp4',
    uploadStatus = 'uploaded'
  } = metadata;

  if (!id || !projectId || !userId || !storageKey) {
    throw new Error('Clip ID, Project ID, User ID, and Storage key are required.');
  }
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase credentials are not configured in backend environment.');
  }

  const client = getSupabaseClient();
  const now = new Date().toISOString();
  const record = {
    id,
    user_id: userId,
    project_id: projectId,
    clip_name: clipName || `${id}.mp4`,
    storage_key: storageKey,
    file_size: Number(fileSize) || 0,
    duration: Number(duration) || 0,
    mime_type: mimeType,
    upload_status: uploadStatus,
    uploaded_at: now,
    updated_at: now
  };

  const { data, error } = await client
    .from('project_clips')
    .upsert(record, { onConflict: 'id' })
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to save clip metadata in Supabase: ${error.message}`);
  }
  return { success: true, clip: data };
};

export const fetchProjectClipsMetadata = async (projectId, userId = null) => {
  if (!isSupabaseConfigured() || !projectId) return [];
  try {
    let query = getSupabaseClient()
      .from('project_clips')
      .select('*')
      .eq('project_id', projectId)
      .order('created_at', { ascending: true });
    if (userId) query = query.eq('user_id', userId);
    const { data, error } = await query;
    return error ? [] : data || [];
  } catch {
    return [];
  }
};

export const deleteProjectClipsMetadata = async (projectId, userId = null) => {
  if (!isSupabaseConfigured() || !projectId) return { success: true };
  try {
    let query = getSupabaseClient().from('project_clips').delete().eq('project_id', projectId);
    if (userId) query = query.eq('user_id', userId);
    const { error } = await query;
    return error ? { success: false, error: error.message } : { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
};

export const deleteClipMetadata = async (clipId, userId = null) => {
  if (!isSupabaseConfigured() || !clipId) return { success: true };
  try {
    let query = getSupabaseClient().from('project_clips').delete().eq('id', clipId);
    if (userId) query = query.eq('user_id', userId);
    const { error } = await query;
    return error ? { success: false, error: error.message } : { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
};

export const persistSchedule = async (scheduleData, entriesData = []) => {
  const {
    id,
    userId,
    projectId,
    startDate,
    startTime,
    intervalValue,
    intervalUnit,
    timezone = 'UTC',
    caption = '',
    thumbnailStorageKey = null,
    thumbnailMetadata = {},
    status = 'scheduled'
  } = scheduleData;

  if (!projectId || !userId || !startDate || !startTime || !intervalValue || intervalValue <= 0) {
    throw new Error('Missing required schedule fields.');
  }
  const totalMinutes = intervalUnit === 'minutes' ? Number(intervalValue) : Number(intervalValue) * 60;
  if (!Number.isFinite(totalMinutes) || totalMinutes < 5) {
    throw new Error('Posting interval must be at least 5 minutes.');
  }
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase credentials are not configured.');
  }

  const client = getSupabaseClient();
  const now = new Date().toISOString();
  const scheduleId = id || `sch_${projectId}_${Date.now()}`;

  const { data: savedSchedule, error: schedErr } = await client
    .from('schedules')
    .upsert(
      {
        id: scheduleId,
        user_id: userId,
        project_id: projectId,
        start_date: startDate,
        start_time: startTime,
        interval_value: Number(intervalValue),
        interval_unit: intervalUnit,
        timezone,
        caption: caption || '',
        thumbnail_storage_key: thumbnailStorageKey || null,
        thumbnail_metadata: thumbnailMetadata || {},
        status,
        updated_at: now
      },
      { onConflict: 'project_id' }
    )
    .select()
    .single();

  if (schedErr) {
    throw new Error(`Failed to save schedule in Supabase: ${schedErr.message}`);
  }

  const activeScheduleId = savedSchedule?.id || scheduleId;

  const { data: existingEntries } = await client
    .from('schedule_entries')
    .select('id, clip_id, status')
    .eq('schedule_id', activeScheduleId);

  const publishedClipIds = new Set(
    (existingEntries || []).filter((e) => e.status === 'published').map((e) => e.clip_id)
  );

  await client
    .from('schedule_entries')
    .delete()
    .eq('schedule_id', activeScheduleId)
    .neq('status', 'published');

  const pendingEntries = (entriesData || []).filter((e) => !publishedClipIds.has(e.clipId));
  if (pendingEntries.length > 0) {
    const recordsToInsert = pendingEntries.map((e, idx) => ({
      id: e.id || `se_${activeScheduleId}_${idx + 1}_${Date.now()}`,
      schedule_id: activeScheduleId,
      user_id: userId,
      project_id: projectId,
      clip_id: e.clipId,
      clip_name: e.clipName || `Clip ${idx + 1}`,
      scheduled_at: e.scheduledAt,
      sequence: typeof e.sequence === 'number' ? e.sequence : idx + 1,
      status: e.status === 'published' ? 'published' : 'scheduled',
      created_at: now,
      updated_at: now
    }));

    const { error: entriesErr } = await client.from('schedule_entries').insert(recordsToInsert);
    if (entriesErr) {
      console.warn('[persistSchedule] Error saving entries:', entriesErr.message);
    }
  }

  const { data: allEntries } = await client
    .from('schedule_entries')
    .select('*')
    .eq('schedule_id', activeScheduleId)
    .order('sequence', { ascending: true });

  return { success: true, schedule: savedSchedule, entries: allEntries || [] };
};

export const fetchScheduleByProjectId = async (projectId, userId = null) => {
  if (!isSupabaseConfigured() || !projectId) return { schedule: null, entries: [] };
  try {
    const client = getSupabaseClient();
    let query = client.from('schedules').select('*').eq('project_id', projectId);
    if (userId) query = query.eq('user_id', userId);
    const { data: schedule, error } = await query.maybeSingle();
    if (error || !schedule) return { schedule: null, entries: [] };

    const { data: entries, error: entriesErr } = await client
      .from('schedule_entries')
      .select('*')
      .eq('schedule_id', schedule.id)
      .order('sequence', { ascending: true });

    return { schedule, entries: entriesErr ? [] : entries || [] };
  } catch {
    return { schedule: null, entries: [] };
  }
};

export const deleteScheduleByProjectId = async (projectId, userId = null) => {
  if (!isSupabaseConfigured() || !projectId) return { success: true };
  try {
    let query = getSupabaseClient().from('schedules').delete().eq('project_id', projectId);
    if (userId) query = query.eq('user_id', userId);
    const { error } = await query;
    return error ? { success: false, error: error.message } : { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
};

export const fetchAllSchedules = async (userId = null) => {
  if (!isSupabaseConfigured()) return [];
  try {
    let query = getSupabaseClient()
      .from('schedules')
      .select('*, schedule_entries(id, clip_id, clip_name, scheduled_at, sequence, status)')
      .order('created_at', { ascending: false });
    if (userId) query = query.eq('user_id', userId);

    const { data, error } = await query;
    if (error) return [];

    return (data || []).map((s) => {
      const entries = (s.schedule_entries || []).sort((a, b) => a.sequence - b.sequence);
      const firstEntry = entries[0];
      const now = new Date();
      const pendingStatuses = new Set(['pending', 'scheduled', 'retrying']);
      const nextPlanned =
        entries.find((e) => pendingStatuses.has(e.status) && new Date(e.scheduled_at) > now) ||
        entries.find((e) => pendingStatuses.has(e.status)) ||
        null;

      return {
        id: s.id,
        projectId: s.project_id,
        status: s.status,
        clipCount: entries.length,
        publishedCount: entries.filter((e) => e.status === 'published').length,
        failedCount: entries.filter((e) => e.status === 'failed').length,
        pendingCount: entries.filter((e) => pendingStatuses.has(e.status) || e.status === 'processing').length,
        entries,
        intervalValue: s.interval_value,
        intervalUnit: s.interval_unit,
        firstScheduledAt: firstEntry ? firstEntry.scheduled_at : null,
        nextPlannedAt: nextPlanned ? nextPlanned.scheduled_at : null,
        thumbnailStorageKey: s.thumbnail_storage_key,
        caption: s.caption,
        createdAt: s.created_at,
        updatedAt: s.updated_at
      };
    });
  } catch {
    return [];
  }
};

export const getConnectedInstagramAccount = async (userId = DEFAULT_SANDBOX_USER_ID) => {
  if (!isSupabaseConfigured()) return null;
  try {
    const { data, error } = await getSupabaseClient()
      .from('instagram_accounts')
      .select('id, user_id, platform, instagram_user_id, username, account_name, profile_picture_url, status, token_expires_at, created_at, updated_at')
      .eq('user_id', userId)
      .eq('status', 'connected')
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    return error ? null : data;
  } catch {
    return null;
  }
};

export const getConnectedInstagramAccounts = async (userId = DEFAULT_SANDBOX_USER_ID) => {
  if (!isSupabaseConfigured()) return [];
  try {
    const { data, error } = await getSupabaseClient()
      .from('instagram_accounts')
      .select('id, user_id, platform, instagram_user_id, username, account_name, profile_picture_url, status, token_expires_at, created_at, updated_at')
      .eq('user_id', userId)
      .eq('status', 'connected')
      .order('updated_at', { ascending: false });
    return error ? [] : data || [];
  } catch {
    return [];
  }
};

export const getConnectedInstagramAccountWithToken = async (userId = DEFAULT_SANDBOX_USER_ID) => {
  if (!isSupabaseConfigured()) return null;
  try {
    const { data, error } = await getSupabaseClient()
      .from('instagram_accounts')
      .select('*')
      .eq('user_id', userId)
      .eq('status', 'connected')
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error || !data || !data.access_token) return null;
    return { ...data, access_token: decryptToken(data.access_token) };
  } catch {
    return null;
  }
};

export const saveConnectedInstagramAccount = async ({
  userId = DEFAULT_SANDBOX_USER_ID,
  instagramUserId,
  username,
  accountName = '',
  profilePictureUrl = '',
  accessToken,
  tokenExpiresAt = null
}) => {
  if (!isSupabaseConfigured()) return { success: false, error: 'Supabase is not configured.' };
  try {
    const { data, error } = await getSupabaseClient()
      .from('instagram_accounts')
      .upsert(
        {
          user_id: userId,
          platform: 'instagram',
          instagram_user_id: String(instagramUserId),
          username: String(username),
          account_name: accountName || username,
          profile_picture_url: profilePictureUrl || '',
          access_token: encryptToken(accessToken),
          token_expires_at: tokenExpiresAt,
          status: 'connected',
          updated_at: new Date().toISOString()
        },
        { onConflict: 'user_id,instagram_user_id' }
      )
      .select('id, user_id, platform, instagram_user_id, username, account_name, profile_picture_url, status, token_expires_at, created_at, updated_at')
      .single();

    return error ? { success: false, error: error.message } : { success: true, account: data };
  } catch (err) {
    return { success: false, error: err.message };
  }
};

export const markInstagramAccountStatus = async (accountId, status) => {
  if (!isSupabaseConfigured() || !accountId) return;
  try {
    await getSupabaseClient()
      .from('instagram_accounts')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', accountId);
  } catch {
    // ignore
  }
};

export const pauseUserSchedules = async (userId) => {
  if (!isSupabaseConfigured() || !userId) return;
  try {
    await getSupabaseClient()
      .from('schedules')
      .update({ status: 'paused', updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('status', 'scheduled');
  } catch {
    // ignore
  }
};

export const disconnectInstagramAccount = async (userId = DEFAULT_SANDBOX_USER_ID, instagramUserId = null) => {
  if (!isSupabaseConfigured()) return { success: true };
  try {
    let query = getSupabaseClient()
      .from('instagram_accounts')
      .update({ status: 'disconnected', access_token: '', updated_at: new Date().toISOString() })
      .eq('user_id', userId);
    if (instagramUserId) query = query.eq('instagram_user_id', instagramUserId);

    const { error } = await query;
    if (error) return { success: false, error: error.message };
    await pauseUserSchedules(userId);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
};

export const claimDueScheduleEntries = async (workerId, limit = 5) => {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await getSupabaseClient().rpc('claim_due_schedule_entries', {
    p_worker_id: workerId,
    p_limit: limit
  });
  if (error) throw new Error(`Failed to claim due schedule entries: ${error.message}`);
  return data || [];
};

export const fetchProcessingEntriesWithContainers = async (limit = 5) => {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await getSupabaseClient()
    .from('schedule_entries')
    .select('*')
    .eq('status', 'processing')
    .not('container_id', 'is', null)
    .order('updated_at', { ascending: true })
    .limit(limit);
  if (error) throw new Error(`Failed to fetch processing entries: ${error.message}`);
  return data || [];
};

export const claimSingleScheduleEntry = async (entryId, userId, workerId) => {
  if (!isSupabaseConfigured()) return { claimed: false, error: 'Supabase is not configured.' };
  const client = getSupabaseClient();
  const { data: entry, error: fetchErr } = await client
    .from('schedule_entries')
    .select('*, schedules!inner(*)')
    .eq('id', entryId)
    .single();

  if (fetchErr || !entry) return { claimed: false, error: 'Schedule entry not found.' };
  const schedule = entry.schedules;
  if (schedule.user_id !== userId) return { claimed: false, error: 'Unauthorized.' };
  if (entry.status === 'published') return { claimed: false, error: 'Already published.' };
  if (entry.status === 'cancelled') return { claimed: false, error: 'Entry is cancelled.' };
  if (entry.status === 'processing') return { claimed: false, error: 'Entry is currently processing.' };
  if (entry.status === 'blocked') {
    return { claimed: false, error: 'This clip is blocked until earlier clips in the sequence are published.' };
  }

  // Strict sequential check: no earlier clip may be unpublished (except cancelled)
  const { data: blockers } = await client
    .from('schedule_entries')
    .select('sequence, status')
    .eq('schedule_id', entry.schedule_id)
    .lt('sequence', entry.sequence)
    .in('status', ['pending', 'scheduled', 'processing', 'retrying', 'failed', 'blocked'])
    .order('sequence', { ascending: true })
    .limit(1);

  if (blockers && blockers.length > 0) {
    return {
      claimed: false,
      error: `Previous clip #${blockers[0].sequence} (${blockers[0].status}) must be published first.`
    };
  }

  const now = new Date().toISOString();
  const { data: updated, error: updateErr } = await client
    .from('schedule_entries')
    .update({ status: 'processing', locked_at: now, locked_by: workerId, updated_at: now })
    .eq('id', entryId)
    .in('status', ['pending', 'scheduled', 'failed', 'retrying'])
    .select()
    .maybeSingle();

  if (updateErr || !updated) return { claimed: false, error: 'Entry was already claimed.' };
  return { claimed: true, entry: updated, schedule };
};

export const recalculateSubsequentScheduleEntries = async (scheduleId, afterSequence, referenceTime) => {
  if (!isSupabaseConfigured() || !scheduleId) return;
  try {
    await getSupabaseClient().rpc('recalculate_subsequent_schedule_entries', {
      p_schedule_id: scheduleId,
      p_after_sequence: afterSequence,
      p_reference_time: referenceTime || new Date().toISOString()
    });
  } catch (err) {
    console.warn('[recalculateSubsequentScheduleEntries] Warning:', err.message);
  }
};

export const markSubsequentEntriesBlocked = async (scheduleId, afterSequence) => {
  if (!isSupabaseConfigured() || !scheduleId) return;
  try {
    await getSupabaseClient()
      .from('schedule_entries')
      .update({ status: 'blocked', updated_at: new Date().toISOString() })
      .eq('schedule_id', scheduleId)
      .gt('sequence', afterSequence)
      .in('status', ['pending', 'scheduled']);
  } catch (err) {
    console.warn('[markSubsequentEntriesBlocked] Warning:', err.message);
  }
};

export const updateScheduleEntry = async (entryId, fields) => {
  if (!isSupabaseConfigured() || !entryId) return null;
  const { data, error } = await getSupabaseClient()
    .from('schedule_entries')
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq('id', entryId)
    .select()
    .single();
  return error ? null : data;
};

export const syncScheduleCompletion = async (scheduleId) => {
  if (!isSupabaseConfigured() || !scheduleId) return;
  const client = getSupabaseClient();
  const { data: entries } = await client.from('schedule_entries').select('status').eq('schedule_id', scheduleId);
  if (!entries || entries.length === 0) return;
  if (entries.every((e) => e.status === 'published' || e.status === 'cancelled')) {
    await client
      .from('schedules')
      .update({ status: 'completed', updated_at: new Date().toISOString() })
      .eq('id', scheduleId)
      .in('status', ['scheduled', 'paused']);
  }
};

export const setScheduleStatus = async (projectId, userId, targetStatus) => {
  if (!isSupabaseConfigured()) return { success: false, error: 'Supabase is not configured.' };
  const { data, error } = await getSupabaseClient()
    .from('schedules')
    .update({ status: targetStatus, updated_at: new Date().toISOString() })
    .eq('project_id', projectId)
    .eq('user_id', userId)
    .select()
    .maybeSingle();
  return error || !data ? { success: false, error: error?.message || 'Schedule not found.' } : { success: true, schedule: data };
};

export const cancelScheduleEntryById = async (entryId, userId) => {
  if (!isSupabaseConfigured()) return { success: false, error: 'Supabase is not configured.' };
  const client = getSupabaseClient();
  const { data: entry, error: fetchErr } = await client
    .from('schedule_entries')
    .select('id, schedule_id, sequence, status, schedules!inner(user_id)')
    .eq('id', entryId)
    .single();
  if (fetchErr || !entry) return { success: false, error: 'Schedule entry not found.' };
  if (entry.schedules.user_id !== userId) return { success: false, error: 'Unauthorized.' };
  if (entry.status === 'published') return { success: false, error: 'Already-published entries cannot be cancelled.' };
  if (entry.status === 'processing') {
    return { success: false, error: 'Cannot cancel a clip while Instagram is processing it.' };
  }

  const { data, error } = await client
    .from('schedule_entries')
    .update({ status: 'cancelled', locked_at: null, locked_by: null, updated_at: new Date().toISOString() })
    .eq('id', entryId)
    .select()
    .single();
  if (error) return { success: false, error: error.message };

  const { data: prevPublished } = await client
    .from('schedule_entries')
    .select('published_at')
    .eq('schedule_id', entry.schedule_id)
    .eq('status', 'published')
    .lt('sequence', entry.sequence)
    .order('sequence', { ascending: false })
    .limit(1)
    .maybeSingle();

  const refTime = prevPublished?.published_at || new Date().toISOString();
  await recalculateSubsequentScheduleEntries(entry.schedule_id, entry.sequence, refTime);

  return { success: true, entry: data };
};

export const retryScheduleEntryById = async (entryId, userId) => {
  if (!isSupabaseConfigured()) return { success: false, error: 'Supabase is not configured.' };
  const client = getSupabaseClient();
  const { data: entry, error: fetchErr } = await client
    .from('schedule_entries')
    .select('id, status, schedules!inner(user_id)')
    .eq('id', entryId)
    .single();
  if (fetchErr || !entry) return { success: false, error: 'Schedule entry not found.' };
  if (entry.schedules.user_id !== userId) return { success: false, error: 'Unauthorized.' };
  if (entry.status === 'published') return { success: false, error: 'Entry is already published.' };

  const { data, error } = await client
    .from('schedule_entries')
    .update({
      status: 'scheduled',
      next_retry_at: null,
      last_error_code: null,
      last_error_message: null,
      locked_at: null,
      locked_by: null,
      updated_at: new Date().toISOString()
    })
    .eq('id', entryId)
    .select()
    .single();
  return error ? { success: false, error: error.message } : { success: true, entry: data };
};

export const unpublishScheduleEntryById = async (entryId, userId) => {
  if (!isSupabaseConfigured()) return { success: false, error: 'Supabase is not configured.' };
  const client = getSupabaseClient();
  const { data: entry, error: fetchErr } = await client
    .from('schedule_entries')
    .select('id, schedule_id, schedules!inner(user_id)')
    .eq('id', entryId)
    .single();
  if (fetchErr || !entry) return { success: false, error: 'Schedule entry not found.' };
  if (entry.schedules.user_id !== userId) return { success: false, error: 'Unauthorized.' };

  const now = new Date().toISOString();
  const { data, error } = await client
    .from('schedule_entries')
    .update({
      status: 'scheduled',
      container_id: null,
      instagram_media_id: null,
      instagram_permalink: null,
      published_at: null,
      next_retry_at: null,
      last_error_code: null,
      last_error_message: null,
      locked_at: null,
      locked_by: null,
      updated_at: now
    })
    .eq('id', entryId)
    .select()
    .single();

  if (error) return { success: false, error: error.message };

  await client
    .from('schedules')
    .update({ status: 'scheduled', updated_at: now })
    .eq('id', entry.schedule_id)
    .eq('status', 'completed');

  return { success: true, entry: data };
};
