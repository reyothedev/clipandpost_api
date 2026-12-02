import { Router } from 'express';
import { resolveAuthenticatedUser } from '../middleware/auth.middleware.js';
import { saveProject, listProjects, getProject, deleteProject } from '../controllers/projects.controller.js';

const router = Router();

router.get('/', resolveAuthenticatedUser, listProjects);
router.post('/', resolveAuthenticatedUser, saveProject);
router.get('/:id', resolveAuthenticatedUser, getProject);
router.delete('/:id', resolveAuthenticatedUser, deleteProject);

export default router;
