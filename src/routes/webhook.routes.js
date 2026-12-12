import { Router } from 'express';
import {
  verifyInstagramWebhook,
  receiveInstagramWebhook,
} from '../controllers/webhook.controller.js';

const router = Router();

router.get('/instagram', verifyInstagramWebhook);
router.post('/instagram', receiveInstagramWebhook);

export default router;
