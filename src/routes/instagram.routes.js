import { Router } from 'express';
import {
  connectInstagram,
  handleOAuthCallback,
  getConnectedAccount,
  disconnectAccount,
  publishVideo
} from '../controllers/instagram.controller.js';

const router = Router();

// Initiate OAuth flow
router.get('/connect', connectInstagram);

// OAuth callback endpoint from Meta / Instagram
router.get('/callback', handleOAuthCallback);

// Retrieve connected account details for active session
router.get('/account', getConnectedAccount);

// Publish video to Instagram
router.post('/publish', publishVideo);

// Disconnect Instagram account
router.post('/disconnect', disconnectAccount);

export default router;
