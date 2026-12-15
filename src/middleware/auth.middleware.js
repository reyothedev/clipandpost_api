import crypto from 'crypto';
import { getSupabaseAdminClient as getSupabaseClient, isSupabaseConfigured } from '../config/supabase.js';
import { config } from '../config/env.js';

export const DEFAULT_SANDBOX_USER_ID = '00000000-0000-0000-0000-000000000001';

const TOKEN_CACHE_TTL_MS = 30 * 1000;
const MAX_TOKEN_CACHE_SIZE = 500;
const verifiedTokenCache = new Map();

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function getCachedVerifiedUser(tokenHash) {
  const entry = verifiedTokenCache.get(tokenHash);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAtMs) {
    verifiedTokenCache.delete(tokenHash);
    return null;
  }
  return entry.user;
}

function setCachedVerifiedUser(tokenHash, user, expiresAtMs) {
  if (expiresAtMs <= Date.now()) return;
  if (verifiedTokenCache.size >= MAX_TOKEN_CACHE_SIZE) {
    const oldestKey = verifiedTokenCache.keys().next().value;
    if (oldestKey) verifiedTokenCache.delete(oldestKey);
  }
  verifiedTokenCache.set(tokenHash, { user, expiresAtMs });
}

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

    const tokenHash = hashToken(token);
    const cachedUser = getCachedVerifiedUser(tokenHash);
    if (cachedUser) {
      req.userId = cachedUser.id;
      req.user = cachedUser;
      req.isAuthenticated = true;
      return next();
    }

    const client = getSupabaseClient();
    let verifiedUser = null;
    let expiresAtMs = Date.now() + TOKEN_CACHE_TTL_MS;

    if (typeof client.auth.getClaims === 'function') {
      const { data, error } = await client.auth.getClaims(token);
      if (!error && data?.claims?.sub) {
        verifiedUser = {
          id: data.claims.sub,
          email: data.claims.email || '',
        };
        if (data.claims.exp) {
          expiresAtMs = Math.min(expiresAtMs, Number(data.claims.exp) * 1000 - 5000);
        }
      }
    } else {
      const { data, error } = await client.auth.getUser(token);
      if (!error && data?.user) {
        verifiedUser = data.user;
      }
    }

    if (!verifiedUser) {
      req.userId = DEFAULT_SANDBOX_USER_ID;
      req.user = null;
      req.isAuthenticated = false;
      return next();
    }

    setCachedVerifiedUser(tokenHash, verifiedUser, expiresAtMs);
    req.userId = verifiedUser.id;
    req.user = verifiedUser;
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
