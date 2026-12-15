import { Router } from 'express';
import healthRoutes from './health.routes.js';
import instagramRoutes from './instagram.routes.js';
import uploadRoutes from './upload.routes.js';
import scheduleRoutes from './schedule.routes.js';
import publishingRoutes from './publishing.routes.js';
import projectsRoutes from './projects.routes.js';
import automationsRoutes from './automations.routes.js';
import engagementRoutes from './engagement.routes.js';
import linkInBioRoutes from './linkInBio.routes.js';
import webhookRoutes from './webhook.routes.js';
import { handleOAuthCallback } from '../controllers/instagram.controller.js';

const router = Router();

// Health check endpoint
router.use('/health', healthRoutes);

// Projects metadata module
router.use('/projects', projectsRoutes);

// DM Automations configuration module
router.use('/automations', automationsRoutes);

// Engagement Mini-CRM (Contacts & Conversations) module
router.use('/engagement', engagementRoutes);

// Link in Bio workspace & public page module
router.use('/link-in-bio', linkInBioRoutes);

// Instagram account connection & OAuth module
router.use('/instagram', instagramRoutes);
router.get('/auth/instagram/callback', handleOAuthCallback);

// Instagram webhooks module (Follow-to-Continue comment & postback events)
router.use('/webhooks', webhookRoutes);

// R2 upload & clip metadata module
router.use('/upload', uploadRoutes);

// Schedule & schedule-entry management module
router.use('/', scheduleRoutes);

// Publishing & cron worker module
router.use('/', publishingRoutes);

export default router;
