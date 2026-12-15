import { Router } from 'express';
import { resolveAuthenticatedUser } from '../middleware/auth.middleware.js';
import {
  listPages,
  checkSlug,
  createPage,
  updatePage,
  publishPage,
  unpublishPage,
  removePage,
  presignImageUpload,
  getPublicPage,
  trackPublicView,
  trackPublicClick,
  getPublicRedirectMeta,
  trackPublicRedirectVisit,
  continuePublicRedirect,
} from '../controllers/linkInBio.controller.js';

const router = Router();

// Public promotional redirect endpoints (no auth required)
router.get('/public/redirect/:token', getPublicRedirectMeta);
router.post('/public/redirect/:token/visit', trackPublicRedirectVisit);
router.post('/public/redirect/:token/continue', continuePublicRedirect);

// Public visitor endpoints (no auth required)
router.get('/public/:slug', getPublicPage);
router.post('/public/:slug/view', trackPublicView);
router.post('/public/:slug/links/:linkId/click', trackPublicClick);

// Authenticated creator management endpoints
router.get('/pages', resolveAuthenticatedUser, listPages);
router.post('/pages', resolveAuthenticatedUser, createPage);
router.get('/slug-available', resolveAuthenticatedUser, checkSlug);
router.post('/upload/presign', resolveAuthenticatedUser, presignImageUpload);
router.patch('/pages/:id', resolveAuthenticatedUser, updatePage);
router.post('/pages/:id/publish', resolveAuthenticatedUser, publishPage);
router.post('/pages/:id/unpublish', resolveAuthenticatedUser, unpublishPage);
router.delete('/pages/:id', resolveAuthenticatedUser, removePage);

export default router;
