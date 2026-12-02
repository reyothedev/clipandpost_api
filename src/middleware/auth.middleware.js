import { getSupabaseAdminClient as getSupabaseClient, isSupabaseConfigured } from '../config/supabase.js';
import { config } from '../config/env.js';

export const DEFAULT_SANDBOX_USER_ID = '00000000-0000-0000-0000-000000000001';

/**
 * Extracts and verifies the authenticated user from Authorization: Bearer <token>.
 * Falls back to DEFAULT_SANDBOX_USER_ID in unauthenticated local development.
 */
export const resolveAuthenticatedUser = async (req, res, next) => {
  if (!isSupabaseConfigured()) {
    req.userId = DEFAULT_SANDBOX_USER_ID;
    req.user = null;
    req.isAuthenticated = false;
    return next();
  }

  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

    if (!token) {
      req.userId = DEFAULT_SANDBOX_USER_ID;
      req.user = null;
      req.isAuthenticated = false;
      return next();
    }

    const client = getSupabaseClient();
    const { data, error } = await client.auth.getUser(token);

    if (error || !data?.user) {
      req.userId = DEFAULT_SANDBOX_USER_ID;
      req.user = null;
      req.isAuthenticated = false;
      return next();
    }

    req.userId = data.user.id;
    req.user = data.user;
    req.isAuthenticated = true;
    return next();
  } catch (err) {
    console.warn('[auth.middleware] Error verifying token:', err.message);
    req.userId = DEFAULT_SANDBOX_USER_ID;
    req.user = null;
    req.isAuthenticated = false;
    return next();
  }
};

/**
 * Protects cron/worker endpoints using CRON_SECRET.
 */
export const verifyCronSecret = (req, res, next) => {
  const cronSecret = config.cronSecret;
  if (!cronSecret) {
    if (!config.isProduction) return next();
    return res.status(401).json({ success: false, error: 'CRON_SECRET is not configured.' });
  }

  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const headerSecret = req.headers['x-cron-secret'] || '';

  if (bearer === cronSecret || headerSecret === cronSecret) {
    return next();
  }

  return res.status(401).json({ success: false, error: 'Unauthorized cron invocation.' });
};
