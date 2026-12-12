import {
  persistSchedule,
  fetchScheduleByProjectId,
  deleteScheduleByProjectId,
  fetchAllSchedules,
  setScheduleStatus,
  cancelScheduleEntryById,
  retryScheduleEntryById,
  unpublishScheduleEntryById
} from '../services/supabase/db.service.js';

export const getSchedule = async (req, res, next) => {
  try {
    const projectId = req.query.projectId;
    if (!projectId) {
      return res.status(400).json({ success: false, error: 'projectId parameter is required.' });
    }
    const data = await fetchScheduleByProjectId(projectId, req.userId);
    return res.json({ success: true, schedule: data.schedule, entries: data.entries });
  } catch (err) {
    return next(err);
  }
};

export const saveSchedule = async (req, res, next) => {
  try {
    const { schedule, entries } = req.body || {};
    if (!schedule || !schedule.projectId) {
      return res.status(400).json({ success: false, error: 'Missing schedule data or projectId.' });
    }
    const result = await persistSchedule({ ...schedule, userId: req.userId }, entries || []);
    return res.json({ success: true, schedule: result.schedule, entries: result.entries });
  } catch (err) {
    if (err.message?.includes('Instagram account') || err.message?.includes('Missing required') || err.message?.includes('interval')) {
      return res.status(400).json({ success: false, error: err.message });
    }
    return next(err);
  }
};

export const removeSchedule = async (req, res, next) => {
  try {
    const projectId = req.query.projectId;
    if (!projectId) {
      return res.status(400).json({ success: false, error: 'projectId parameter is required.' });
    }
    const result = await deleteScheduleByProjectId(projectId, req.userId);
    if (!result.success) {
      return res.status(500).json({ success: false, error: result.error });
    }
    return res.json({ success: true });
  } catch (err) {
    return next(err);
  }
};

export const listSchedules = async (req, res, next) => {
  try {
    const schedules = await fetchAllSchedules(req.userId);
    return res.json({ success: true, schedules });
  } catch (err) {
    return next(err);
  }
};

export const manageSchedule = async (req, res, next) => {
  try {
    const { action, projectId, entryId } = req.body || {};
    if (!action) {
      return res.status(400).json({ success: false, error: 'action is required.' });
    }

    if (action === 'pause' || action === 'resume') {
      if (!projectId) {
        return res.status(400).json({ success: false, error: 'projectId is required for pause/resume.' });
      }
      const targetStatus = action === 'pause' ? 'paused' : 'scheduled';
      const result = await setScheduleStatus(projectId, req.userId, targetStatus);
      return result.success
        ? res.json({ success: true, schedule: result.schedule })
        : res.status(400).json({ success: false, error: result.error });
    }

    if (action === 'cancel_entry') {
      if (!entryId) return res.status(400).json({ success: false, error: 'entryId is required.' });
      const result = await cancelScheduleEntryById(entryId, req.userId);
      return result.success
        ? res.json({ success: true, entry: result.entry })
        : res.status(400).json({ success: false, error: result.error });
    }

    if (action === 'retry_entry') {
      if (!entryId) return res.status(400).json({ success: false, error: 'entryId is required.' });
      const result = await retryScheduleEntryById(entryId, req.userId);
      return result.success
        ? res.json({ success: true, entry: result.entry })
        : res.status(400).json({ success: false, error: result.error });
    }

    if (action === 'unpublish_entry') {
      if (!entryId) return res.status(400).json({ success: false, error: 'entryId is required.' });
      const result = await unpublishScheduleEntryById(entryId, req.userId);
      return result.success
        ? res.json({ success: true, entry: result.entry })
        : res.status(400).json({ success: false, error: result.error });
    }

    return res.status(400).json({ success: false, error: `Unsupported action "${action}".` });
  } catch (err) {
    return next(err);
  }
};
