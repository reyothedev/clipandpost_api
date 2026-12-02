import { Router } from 'express';
import { resolveAuthenticatedUser } from '../middleware/auth.middleware.js';
import {
  getUploadStatus,
  presignUpload,
  completeUpload,
  deleteUpload
} from '../controllers/upload.controller.js';

const router = Router();

router.get('/status', resolveAuthenticatedUser, getUploadStatus);
router.post('/presign', resolveAuthenticatedUser, presignUpload);
router.post('/complete', resolveAuthenticatedUser, completeUpload);
router.delete('/delete', resolveAuthenticatedUser, deleteUpload);

export default router;
