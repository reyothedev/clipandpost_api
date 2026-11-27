import { log } from "console";
import { config } from "../config/env.js";
import instagramService from "../services/instagram.service.js";

/**
 * Helper to parse Cookie header into key-value map.
 * @param {string} cookieHeader
 * @returns {Record<string, string>}
 */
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

    // Store state in httpOnly cookie for CSRF verification
    res.cookie("ig_oauth_state", state, {
      httpOnly: true,
      secure: config.isProduction,
      sameSite: "lax",
      maxAge: 15 * 60 * 1000, // 15 minutes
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
    console.log(error);

    next(error);
  }
};

/**
 * Handles the OAuth redirect callback from Meta/Instagram.
 * GET /api/instagram/callback
 */
export const handleOAuthCallback = async (req, res, next) => {
  try {
    const { code, state, error, error_reason, error_description } = req.query;

    // 1. Handle user cancellation or Meta authorization errors
    if (error || error_reason) {
      const errorMessage =
        error_description ||
        error_reason ||
        "Instagram authorization was denied or cancelled.";
      return res.redirect(
        `${config.frontendUrl}/?instagram_error=${encodeURIComponent(errorMessage)}`,
      );
    }

    if (!code) {
      return res.redirect(
        `${config.frontendUrl}/?instagram_error=${encodeURIComponent("No authorization code received from Instagram.")}`,
      );
    }

    // 2. Validate CSRF state token
    const cookies = parseCookies(req.headers.cookie);
    const cookieState = cookies.ig_oauth_state;

    // Verify against both stored states and cookie
    const isValidState = instagramService.validateOAuthState(state);
    if (!isValidState || (cookieState && cookieState !== state)) {
      return res.redirect(
        `${config.frontendUrl}/?instagram_error=${encodeURIComponent(
          "Security check failed: Invalid or expired OAuth state token. Please try again.",
        )}`,
      );
    }

    // Clear OAuth state cookie
    res.clearCookie("ig_oauth_state");

    // 3. Exchange authorization code for short-lived access token
    const tokenData = await instagramService.exchangeCodeForToken(String(code));

    // 4. Exchange for long-lived access token (60 days)
    const longLivedData = await instagramService.getLongLivedToken(
      tokenData.access_token,
    );

    // 5. Query user profile from graph.instagram.com/v21.0/me
    const profile = await instagramService.getInstagramProfile(
      longLivedData.access_token,
    );

    // 6. Store connected account in secure session
    const sessionId = instagramService.createConnectionSession({
      instagram_user_id: profile.user_id,
      username: profile.username,
      account_name: profile.name || profile.username,
      account_type: profile.account_type,
      profile_picture_url: profile.profile_picture_url,
      access_token: longLivedData.access_token,
      expiresInSeconds: longLivedData.expires_in,
    });

    // 7. Set secure session cookie
    res.cookie("ig_session_id", sessionId, {
      httpOnly: true,
      secure: config.isProduction,
      sameSite: "lax",
      maxAge: 60 * 24 * 3600 * 1000, // 60 days
    });

    // 8. Redirect back to frontend with confirmation and session token
    return res.redirect(
      `${config.frontendUrl}/?instagram_connected=true&session_id=${sessionId}`,
    );
  } catch (error) {
    const errorMsg =
      error.message ||
      "An unexpected error occurred during Instagram connection.";
    return res.redirect(
      `${config.frontendUrl}/?instagram_error=${encodeURIComponent(errorMsg)}`,
    );
  }
};

/**
 * Retrieves the currently connected Instagram account for the user's session.
 * GET /api/instagram/account
 */
export const getConnectedAccount = async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const sessionId = req.query.session_id || cookies.ig_session_id;

    if (!sessionId) {
      return res.status(200).json({
        success: true,
        connected: false,
      });
    }

    const account = instagramService.getConnectedAccount(sessionId);

    if (!account) {
      return res.status(200).json({
        success: true,
        connected: false,
      });
    }

    return res.status(200).json({
      success: true,
      connected: true,
      account,
    });
  } catch (error) {
    next(error);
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

    if (sessionId) {
      instagramService.removeConnectionSession(sessionId);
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

export default {
  connectInstagram,
  handleOAuthCallback,
  getConnectedAccount,
  disconnectAccount,
};
