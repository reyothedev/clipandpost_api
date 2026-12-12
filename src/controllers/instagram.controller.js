import crypto from "crypto";
import { config } from "../config/env.js";
import instagramService from "../services/instagram.service.js";
import { getSupabaseAdminClient, isSupabaseConfigured } from "../config/supabase.js";
import { DEFAULT_SANDBOX_USER_ID } from "../middleware/auth.middleware.js";
import {
  saveConnectedInstagramAccount,
  getConnectedInstagramAccounts as fetchConnectedAccountsForUser,
  getConnectedInstagramAccountWithToken,
  disconnectInstagramAccount,
} from "../services/supabase/db.service.js";
import { ensureInstagramWebhookSubscription } from "../services/automations/followGate.service.js";

const parseCookies = (cookieHeader) => {
  if (!cookieHeader) return {};
  const cookies = {};
  cookieHeader.split(";").forEach((cookie) => {
    const parts = cookie.split("=");
    const name = parts[0].trim();
    if (name) {
      cookies[name] = decodeURIComponent(parts.slice(1).join("="));
    }
  });
  return cookies;
};

const signOAuthUserBinding = (state, userId) => {
  const secret = config.instagram.appSecret || "clipandpost_oauth_secret";
  const hmac = crypto
    .createHmac("sha256", secret)
    .update(`${state}.${userId}`)
    .digest("hex");
  return `${userId}.${hmac}`;
};

const verifyOAuthUserBinding = (cookieVal, state) => {
  if (!cookieVal || !state) return DEFAULT_SANDBOX_USER_ID;
  const dotIdx = cookieVal.lastIndexOf(".");
  if (dotIdx <= 0) return DEFAULT_SANDBOX_USER_ID;
  const userId = cookieVal.slice(0, dotIdx);
  const sig = cookieVal.slice(dotIdx + 1);
  const secret = config.instagram.appSecret || "clipandpost_oauth_secret";
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${state}.${userId}`)
    .digest("hex");
  try {
    if (
      sig.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"))
    ) {
      return userId;
    }
  } catch {
    return DEFAULT_SANDBOX_USER_ID;
  }
  return DEFAULT_SANDBOX_USER_ID;
};

/**
 * Initiates the Instagram OAuth authorization flow.
 * GET /api/instagram/connect
 */
export const connectInstagram = async (req, res, next) => {
  try {
    if (!instagramService.isInstagramConfigured()) {
      return res.status(400).json({
        success: false,
        message:
          "Instagram OAuth credentials are not configured. Please set INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET in backend .env.",
      });
    }

    const state = instagramService.generateOAuthState();
    const userId = req.userId || DEFAULT_SANDBOX_USER_ID;

    res.cookie("ig_oauth_state", state, {
      httpOnly: true,
      secure: config.isProduction,
      sameSite: "lax",
      maxAge: 15 * 60 * 1000,
    });

    res.cookie("ig_oauth_user", signOAuthUserBinding(state, userId), {
      httpOnly: true,
      secure: config.isProduction,
      sameSite: "lax",
      maxAge: 15 * 60 * 1000,
    });

    const authUrl = instagramService.buildAuthorizationUrl(state);

    if (req.query.json === "true") {
      return res.status(200).json({
        success: true,
        authUrl,
      });
    }

    return res.redirect(authUrl);
  } catch (error) {
    next(error);
  }
};

const getDashboardRedirectUrl = (_req, queryString = "") => {
  const base = config.frontendUrl || "http://localhost:3000";
  return `${base.replace(/\/+$/, "")}/app/dashboard${queryString}`;
};

/**
 * Handles the OAuth redirect callback from Meta/Instagram.
 * GET /api/instagram/callback
 */
export const handleOAuthCallback = async (req, res) => {
  try {
    const { code, state, error, error_reason, error_description } = req.query;

    if (error || error_reason) {
      const errorMessage =
        error_description ||
        error_reason ||
        "Instagram authorization was denied or cancelled.";
      return res.redirect(
        getDashboardRedirectUrl(req, `?instagram_error=${encodeURIComponent(errorMessage)}`)
      );
    }

    if (!code) {
      return res.redirect(
        getDashboardRedirectUrl(req, `?instagram_error=${encodeURIComponent("No authorization code received from Instagram.")}`)
      );
    }

    const cookies = parseCookies(req.headers.cookie);
    const cookieState = cookies.ig_oauth_state;

    const isValidState = instagramService.validateOAuthState(state, cookieState);
    if (!isValidState) {
      return res.redirect(
        getDashboardRedirectUrl(
          req,
          `?instagram_error=${encodeURIComponent(
            "Security check failed: Invalid or expired OAuth state token. Please try again."
          )}`
        )
      );
    }

    const oauthUserId = verifyOAuthUserBinding(cookies.ig_oauth_user, state);

    res.clearCookie("ig_oauth_state");
    res.clearCookie("ig_oauth_user");

    const tokenData = await instagramService.exchangeCodeForToken(String(code));
    const longLivedData = await instagramService.getLongLivedToken(tokenData.access_token);
    const profile = await instagramService.getInstagramProfile(longLivedData.access_token);

    const sessionId = instagramService.createConnectionSession({
      userId: oauthUserId,
      instagram_user_id: profile.user_id,
      username: profile.username,
      account_name: profile.name || profile.username,
      account_type: profile.account_type,
      profile_picture_url: profile.profile_picture_url,
      access_token: longLivedData.access_token,
      expiresInSeconds: longLivedData.expires_in,
    });

    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdminClient();
        await supabase
          .from("profiles")
          .upsert({ id: oauthUserId, updated_at: new Date().toISOString() }, { onConflict: "id" });

        await saveConnectedInstagramAccount({
          userId: oauthUserId,
          instagramUserId: profile.user_id,
          username: profile.username,
          accountName: profile.name || profile.username,
          profilePictureUrl: profile.profile_picture_url || "",
          accessToken: longLivedData.access_token,
          tokenExpiresAt: new Date(
            Date.now() + (longLivedData.expires_in || 5184000) * 1000
          ).toISOString(),
        });

        await ensureInstagramWebhookSubscription({
          igAccountId: profile.user_id,
          accessToken: longLivedData.access_token,
        });
      } catch (dbErr) {
        console.warn("[Instagram Controller] Supabase persistence warning:", dbErr.message);
      }
    }

    res.cookie("ig_session_id", sessionId, {
      httpOnly: true,
      secure: config.isProduction,
      sameSite: "lax",
      maxAge: 60 * 24 * 3600 * 1000,
    });

    return res.redirect(
      getDashboardRedirectUrl(req, `?instagram_connected=true&session_id=${sessionId}`)
    );
  } catch (error) {
    const errorMsg =
      error.message ||
      "An unexpected error occurred during Instagram connection.";
    return res.redirect(
      getDashboardRedirectUrl(req, `?instagram_error=${encodeURIComponent(errorMsg)}`)
    );
  }
};

/**
 * Retrieves the currently connected Instagram account for the active user/session.
 * GET /api/instagram/account
 */
export const getConnectedAccount = async (req, res, next) => {
  try {
    const configured = instagramService.isInstagramConfigured();
    const cookies = parseCookies(req.headers.cookie);
    const sessionId = req.query.session_id || cookies.ig_session_id;
    const userId = req.userId || DEFAULT_SANDBOX_USER_ID;

    let accounts = [];

    if (isSupabaseConfigured()) {
      accounts = await fetchConnectedAccountsForUser(userId);
    }

    if (accounts.length === 0 && !req.isAuthenticated && sessionId) {
      const memAcc = instagramService.getConnectedAccount(sessionId);
      if (memAcc) accounts = [memAcc];
    }

    const account = accounts[0] || null;

    if (!account) {
      return res.status(200).json({
        success: true,
        configured,
        connected: false,
        account: null,
        accounts: [],
      });
    }

    return res.status(200).json({
      success: true,
      configured,
      connected: true,
      account,
      accounts,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Lists recent Instagram posts for the authenticated user's connected account.
 * Read-only helper for automation post selection.
 * GET /api/instagram/media
 */
export const listInstagramMedia = async (req, res) => {
  try {
    const userId = req.userId || DEFAULT_SANDBOX_USER_ID;
    const accountWithToken = await getConnectedInstagramAccountWithToken(userId);
    if (!accountWithToken?.access_token || !accountWithToken?.instagram_user_id) {
      return res.json({ success: true, media: [] });
    }

    const apiVersion = config.instagram.graphApiVersion || 'v21.0';
    const fields = 'id,caption,media_type,permalink,timestamp';
    const endpoint = config.instagram.configId
      ? `https://graph.facebook.com/${apiVersion}/${accountWithToken.instagram_user_id}/media`
      : `https://graph.instagram.com/${apiVersion}/${accountWithToken.instagram_user_id}/media`;

    const url = new URL(endpoint);
    url.searchParams.set('fields', fields);
    url.searchParams.set('limit', '12');
    url.searchParams.set('access_token', accountWithToken.access_token);

    const response = await fetch(url.toString());
    const data = await response.json().catch(() => ({}));

    if (!response.ok || !Array.isArray(data.data)) {
      return res.json({ success: true, media: [] });
    }

    return res.json({
      success: true,
      media: data.data.map((m) => ({
        id: m.id,
        caption: m.caption || '',
        mediaType: m.media_type || 'VIDEO',
        permalink: m.permalink || '',
        timestamp: m.timestamp || null,
      })),
    });
  } catch {
    return res.json({ success: true, media: [] });
  }
};

/**
 * Disconnects the currently connected Instagram account.
 * POST /api/instagram/disconnect
 */
export const disconnectAccount = async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const sessionId =
      req.body?.session_id || req.query.session_id || cookies.ig_session_id;
    const userId = req.userId || DEFAULT_SANDBOX_USER_ID;

    if (sessionId) {
      instagramService.removeConnectionSession(sessionId);
    }

    if (isSupabaseConfigured()) {
      const result = await disconnectInstagramAccount(userId, req.body?.instagramUserId || null);
      if (!result.success) {
        console.warn("[Instagram Controller] Supabase disconnect warning:", result.error);
      }
    }

    res.clearCookie("ig_session_id");

    return res.status(200).json({
      success: true,
      connected: false,
      message: "Instagram account disconnected successfully.",
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Publishes a video to Instagram Reels.
 * POST /api/instagram/publish
 */
export const publishVideo = async (req, res) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const sessionId =
      req.body?.sessionId ||
      req.body?.session_id ||
      req.query.session_id ||
      cookies.ig_session_id;

    const { videoUrl, caption } = req.body || {};

    if (!sessionId) {
      return res.status(401).json({
        success: false,
        message: 'No authenticated Instagram session found. Please connect your Instagram account first.'
      });
    }

    if (!videoUrl) {
      return res.status(400).json({
        success: false,
        message: 'A valid public videoUrl is required to publish.'
      });
    }

    const result = await instagramService.publishReel(sessionId, {
      videoUrl,
      caption
    });

    return res.status(200).json({
      success: true,
      message: 'Video successfully published to Instagram as a Reel!',
      ...result
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message || 'Failed to publish video to Instagram.'
    });
  }
};

export default {
  connectInstagram,
  handleOAuthCallback,
  getConnectedAccount,
  disconnectAccount,
  publishVideo
};
