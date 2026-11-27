import { Router } from 'express';
import healthRoutes from './health.routes.js';

const router = Router();

// Health check endpoint
router.use('/health', healthRoutes);

// Routing structure convention for upcoming modules:
// router.use('/auth', authRoutes);
// router.use('/instagram', instagramRoutes);
// router.use('/projects', projectRoutes);
// router.use('/videos', videoRoutes);
// router.use('/schedules', scheduleRoutes);

export default router;
