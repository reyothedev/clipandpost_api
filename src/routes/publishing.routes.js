import { Router } from 'express';
import { resolveAuthenticatedUser, verifyCronSecret } from '../middleware/auth.middleware.js';
import { publishNow, runCronPublish } from '../controllers/publishing.controller.js';

const router = Router();

router.post('/publish/now', resolveAuthenticatedUser, publishNow);
router.get('/cron/publish', verifyCronSecret, runCronPublish);
router.post('/cron/publish', verifyCronSecret, runCronPublish);

export default router;
