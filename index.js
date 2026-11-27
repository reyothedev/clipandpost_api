import app from './src/app.js';

/**
 * Serverless entrypoint for Vercel
 * Vercel automatically detects Express when the app instance is exported as default.
 * Does not call app.listen() to avoid binding a persistent port in serverless functions.
 */
export default app;
