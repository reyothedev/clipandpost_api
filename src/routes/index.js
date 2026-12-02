import { Router } from 'express';
import healthRoutes from './health.routes.js';
import instagramRoutes from './instagram.routes.js';
import { handleOAuthCallback } from '../controllers/instagram.controller.js';

const router = Router();

// Health check endpoint
router.use('/health', healthRoutes);

// Instagram account connection & publishing API module
router.use('/instagram', instagramRoutes);

// Alias to support /api/auth/instagram/callback (matching Meta dashboard configured redirect URIs)
router.get('/auth/instagram/callback', handleOAuthCallback);

// Routing structure convention for upcoming modules:
// router.use('/auth', authRoutes);
// router.use('/projects', projectRoutes);
// router.use('/videos', videoRoutes);
// router.use('/schedules', scheduleRoutes);

export default router;
