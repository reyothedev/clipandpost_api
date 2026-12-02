import { Router } from 'express';
import { resolveAuthenticatedUser } from '../middleware/auth.middleware.js';
import {
  getSchedule,
  saveSchedule,
  removeSchedule,
  listSchedules,
  manageSchedule
} from '../controllers/schedule.controller.js';

const router = Router();

router.get('/schedule', resolveAuthenticatedUser, getSchedule);
router.post('/schedule', resolveAuthenticatedUser, saveSchedule);
router.delete('/schedule', resolveAuthenticatedUser, removeSchedule);
router.get('/schedules', resolveAuthenticatedUser, listSchedules);
router.post('/schedule/manage', resolveAuthenticatedUser, manageSchedule);

export default router;
