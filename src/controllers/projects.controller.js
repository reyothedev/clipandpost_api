import {
  persistProject,
  fetchProjects,
  fetchProjectById,
  deleteProjectById
} from '../services/supabase/db.service.js';
import { deleteProjectR2Files } from '../services/storage/r2.service.js';

export const saveProject = async (req, res, next) => {
  try {
    const { id, name, description, status, clipDurationSeconds, instagramAccountId } = req.body || {};
    if (!id || !name) {
      return res.status(400).json({ success: false, error: 'Project id and name are required.' });
    }
    const result = await persistProject({
      id,
      userId: req.userId,
      name,
      description,
      status,
      clipDurationSeconds,
      instagramAccountId
    });
    return res.json(result);
  } catch (err) {
    if (err.message?.includes('Instagram account')) {
      return res.status(400).json({ success: false, error: err.message });
    }
    return next(err);
  }
};

export const listProjects = async (req, res, next) => {
  try {
    const projects = await fetchProjects(req.userId);
    return res.json({ success: true, projects });
  } catch (err) {
    return next(err);
  }
};

export const getProject = async (req, res, next) => {
  try {
    const project = await fetchProjectById(req.params.id, req.userId);
    if (!project) {
      return res.status(404).json({ success: false, error: 'Project not found.' });
    }
    return res.json({ success: true, project });
  } catch (err) {
    return next(err);
  }
};

export const deleteProject = async (req, res, next) => {
  try {
    const projectId = req.params.id;
    await deleteProjectR2Files(req.userId, projectId);
    const result = await deleteProjectById(projectId, req.userId);
    if (!result.success) {
      return res.status(500).json({ success: false, error: result.error });
    }
    return res.json({ success: true, deletedId: projectId });
  } catch (err) {
    return next(err);
  }
};
