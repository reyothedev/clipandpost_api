import { Router } from 'express';
import { resolveAuthenticatedUser } from '../middleware/auth.middleware.js';
import {
  connectInstagram,
  handleOAuthCallback,
  getConnectedAccount,
  listInstagramMedia,
  disconnectAccount,
  publishVideo
} from '../controllers/instagram.controller.js';

const router = Router();

// Initiate OAuth flow
router.get('/connect', resolveAuthenticatedUser, connectInstagram);

// OAuth callback endpoint from Meta / Instagram
router.get('/callback', handleOAuthCallback);

// Retrieve connected account details for active session
router.get('/account', resolveAuthenticatedUser, getConnectedAccount);

// Read-only recent Instagram posts for automation post picker
router.get('/media', resolveAuthenticatedUser, listInstagramMedia);

// Publish video to Instagram
router.post('/publish', resolveAuthenticatedUser, publishVideo);

// Disconnect Instagram account
router.post('/disconnect', resolveAuthenticatedUser, disconnectAccount);

export default router;
