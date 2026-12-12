import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import morgan from 'morgan';
import { config } from './config/env.js';
import apiRoutes from './routes/index.js';
import { notFoundHandler, errorHandler } from './middleware/error.middleware.js';

const app = express();

// Security headers
app.use(helmet());

// Cross-Origin Resource Sharing
app.use(
  cors({
    origin: config.frontendUrl,
    credentials: true
  })
);

// HTTP request logging
const morganFormat = config.isProduction ? 'combined' : 'dev';
app.use(morgan(morganFormat));

// Body parsing (preserve rawBody for Meta X-Hub-Signature-256 verification)
app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true }));

// API routes
app.use('/api', apiRoutes);

// Forward /dashboard and /app/dashboard requests on the API server to the frontend
app.get('/dashboard', (req, res) => {
  const base = config.frontendUrl || 'http://localhost:3000';
  const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  return res.redirect(`${base.replace(/\/+$/, '')}/app/dashboard${query}`);
});

// Catch 404 for unknown routes
app.use(notFoundHandler);

// Centralized error handling
app.use(errorHandler);

export default app;
