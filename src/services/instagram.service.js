import crypto from 'crypto';
import { config } from '../config/env.js';

// In-memory state store for CSRF validation (with 15 min TTL)
const stateStore = new Map();

// In-memory session store for connected test accounts (with 7 day TTL)
const sessionStore = new Map();

// Cleanup expired states and sessions periodically
setInterval(() => {
  const now = Date.now();
  for (const [state, data] of stateStore.entries()) {
    if (data.expiresAt < now) {
      stateStore.delete(state);
    }
  }
  for (const [id, session] of sessionStore.entries()) {
    if (session.expiresAt && session.expiresAt < now) {
      sessionStore.delete(id);
    }
  }
}, 60 * 1000).unref();

/**
 * Checks if Instagram OAuth credentials are fully configured.
 * @returns {boolean}
 */
export const isInstagramConfigured = () => {
  return Boolean(config.instagram.appId && config.instagram.appSecret);
};

/**
 * Generates a cryptographically secure random state token for CSRF protection.
 * @returns {string}
 */
export const generateOAuthState = () => {
  const state = crypto.randomBytes(32).toString('hex');
  stateStore.set(state, {
    createdAt: Date.now(),
    expiresAt: Date.now() + 15 * 60 * 1000 // 15 minutes TTL
  });
  return state;
};

/**
 * Validates the OAuth state token returned by Instagram against stored states.
 * Consumes the token upon verification (one-time use).
 * @param {string} state
 * @returns {boolean}
 */
export const validateOAuthState = (state) => {
  if (!state || typeof state !== 'string') return false;
  const entry = stateStore.get(state);
  if (!entry) return false;

  stateStore.delete(state); // One-time use

  if (entry.expiresAt < Date.now()) {
    return false;
  }
  return true;
};

/**
 * Builds the official Meta / Instagram OAuth authorization URL.
 * Uses Business Login for Instagram (Instagram API with Instagram Login).
 *
 * @param {string} state - CSRF state token
 * @returns {string} The full authorization URL
 */
export const buildAuthorizationUrl = (state) => {
  if (!isInstagramConfigured()) {
    throw new Error(
      'Instagram App ID or App Secret is not configured in backend environment variables (INSTAGRAM_APP_ID / INSTAGRAM_APP_SECRET).'
    );
  }

  const { appId, redirectUri, scopes } = config.instagram;

  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopes,
    state
  });

  return `https://www.instagram.com/oauth/authorize?${params.toString()}`;
};

/**
 * Exchanges the temporary authorization code for a short-lived Instagram User Access Token.
 *
 * @param {string} rawCode - Authorization code from callback redirect
 * @returns {Promise<{ access_token: string, user_id: string }>}
 */
export const exchangeCodeForToken = async (rawCode) => {
  if (!rawCode) {
    throw new Error('Authorization code is required for token exchange.');
  }

  // Instagram sometimes appends '#_' to the redirect URI query parameter
  const code = rawCode.replace(/#_$/, '');
  const { appId, appSecret, redirectUri } = config.instagram;

  const formBody = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
    code
  });

  const response = await fetch('https://api.instagram.com/oauth/access_token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: formBody.toString()
  });

  const data = await response.json();

  if (!response.ok || data.error_type || data.error_message) {
    const errorMsg =
      data.error_message ||
      data.error?.message ||
      `Token exchange failed with status ${response.status}`;
    throw new Error(errorMsg);
  }

  return {
    access_token: data.access_token,
    user_id: String(data.user_id)
  };
};

/**
 * Exchanges a short-lived Instagram token (1 hour) for a long-lived token (60 days).
 *
 * @param {string} shortLivedToken
 * @returns {Promise<{ access_token: string, token_type: string, expires_in: number }>}
 */
export const getLongLivedToken = async (shortLivedToken) => {
  const { appSecret } = config.instagram;

  const params = new URLSearchParams({
    grant_type: 'ig_exchange_token',
    client_secret: appSecret,
    access_token: shortLivedToken
  });

  const response = await fetch(
    `https://graph.instagram.com/access_token?${params.toString()}`
  );

  const data = await response.json();

  if (!response.ok || data.error) {
    // If long-lived exchange fails, we can fall back to the short-lived token
    console.warn(
      '[Instagram Service] Long-lived token exchange notice:',
      data.error?.message || response.statusText
    );
    return {
      access_token: shortLivedToken,
      token_type: 'bearer',
      expires_in: 3600 // 1 hour default
    };
  }

  return {
    access_token: data.access_token,
    token_type: data.token_type || 'bearer',
    expires_in: data.expires_in || 5184000 // 60 days in seconds
  };
};

/**
 * Retrieves basic profile information for the authenticated Instagram user node.
 * Queries graph.instagram.com/v21.0/me.
 *
 * @param {string} accessToken
 * @returns {Promise<{ id: string, user_id: string, username: string, name?: string, account_type?: string, profile_picture_url?: string }>}
 */
export const getInstagramProfile = async (accessToken) => {
  const params = new URLSearchParams({
    fields: 'id,user_id,username,name,account_type,profile_picture_url',
    access_token: accessToken
  });

  const response = await fetch(
    `https://graph.instagram.com/v21.0/me?${params.toString()}`
  );

  const data = await response.json();

  if (!response.ok || data.error) {
    const errorMsg =
      data.error?.message ||
      `Failed to fetch Instagram profile (Status ${response.status})`;
    throw new Error(errorMsg);
  }

  return {
    id: data.id,
    user_id: data.user_id || data.id,
    username: data.username,
    name: data.name || '',
    account_type: data.account_type || 'PROFESSIONAL',
    profile_picture_url: data.profile_picture_url || ''
  };
};

/**
 * Stores the authenticated Instagram account connection in a secure session.
 *
 * @param {Object} connectionData
 * @returns {string} sessionId
 */
export const createConnectionSession = (connectionData) => {
  const sessionId = crypto.randomUUID();
  const expiresAt = Date.now() + (connectionData.expiresInSeconds || 60 * 24 * 3600) * 1000;

  sessionStore.set(sessionId, {
    ...connectionData,
    sessionId,
    connectedAt: new Date().toISOString(),
    expiresAt
  });

  return sessionId;
};

/**
 * Retrieves the connected account public details by session ID.
 * Strips out sensitive access tokens so secrets never leave the backend.
 *
 * @param {string} sessionId
 * @returns {Object|null}
 */
export const getConnectedAccount = (sessionId) => {
  if (!sessionId) return null;
  const session = sessionStore.get(sessionId);
  if (!session) return null;

  if (session.expiresAt && session.expiresAt < Date.now()) {
    sessionStore.delete(sessionId);
    return null;
  }

  // Return only safe public fields; never expose access_token
  return {
    sessionId: session.sessionId,
    instagram_user_id: session.instagram_user_id,
    username: session.username,
    account_name: session.account_name,
    account_type: session.account_type,
    profile_picture_url: session.profile_picture_url,
    connected_at: session.connectedAt,
    status: 'connected'
  };
};

/**
 * Removes the connection session (disconnect).
 * @param {string} sessionId
 * @returns {boolean}
 */
export const removeConnectionSession = (sessionId) => {
  if (!sessionId) return false;
  return sessionStore.delete(sessionId);
};

export default {
  isInstagramConfigured,
  generateOAuthState,
  validateOAuthState,
  buildAuthorizationUrl,
  exchangeCodeForToken,
  getLongLivedToken,
  getInstagramProfile,
  createConnectionSession,
  getConnectedAccount,
  removeConnectionSession
};
