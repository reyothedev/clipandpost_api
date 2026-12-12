import { Router } from 'express';
import { resolveAuthenticatedUser } from '../middleware/auth.middleware.js';
import {
  getFollowGateCapability,
  listAutomations,
  getAutomation,
  createAutomation,
  updateAutomation,
  deleteAutomation,
} from '../controllers/automations.controller.js';

const router = Router();

router.get('/capabilities/follow-gate', resolveAuthenticatedUser, getFollowGateCapability);
router.get('/', resolveAuthenticatedUser, listAutomations);
router.get('/:id', resolveAuthenticatedUser, getAutomation);
router.post('/', resolveAuthenticatedUser, createAutomation);
router.patch('/:id', resolveAuthenticatedUser, updateAutomation);
router.delete('/:id', resolveAuthenticatedUser, deleteAutomation);

export default router;
