import app from './app.js';
import { config } from './config/env.js';

// Only start the HTTP listener when running standalone (local development/testing)
// In Vercel serverless environments, Vercel executes the exported app directly
if (!process.env.VERCEL) {
  const server = app.listen(config.port, () => {
    console.log(`[ClipAndPost API] Server running in ${config.nodeEnv} mode on port ${config.port}`);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[ClipAndPost API] Port ${config.port} is already in use. Please free the port or change PORT in .env.`);
    } else {
      console.error('[ClipAndPost API] Server error:', err);
    }
    process.exit(1);
  });

  // Handle graceful shutdown
  const shutdown = (signal) => {
    console.log(`\n[ClipAndPost API] Received ${signal}. Shutting down gracefully...`);
    server.close(() => {
      console.log('[ClipAndPost API] Server closed.');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

export default app;
