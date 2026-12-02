import { log } from "console";
import { config } from "../config/env.js";
import instagramService from "../services/instagram.service.js";
import { getSupabaseAdminClient, isSupabaseConfigured } from "../config/supabase.js";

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

const getDashboardRedirectUrl = (req, queryString = "") => {
  const base = config.frontendUrl || "http://localhost:3000";
  return `${base.replace(/\/+$/, "")}/dashboard${queryString}`;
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
        getDashboardRedirectUrl(req, `?instagram_error=${encodeURIComponent(errorMessage)}`)
      );
    }

    if (!code) {
      return res.redirect(
        getDashboardRedirectUrl(req, `?instagram_error=${encodeURIComponent("No authorization code received from Instagram.")}`)
      );
    }

    // 2. Validate CSRF state token (supports cookies & cryptographic HMAC)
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

    // 7. Persist to Supabase if configured
    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdminClient();
        await supabase.from("instagram_accounts").upsert(
          {
            user_id: "00000000-0000-0000-0000-000000000001",
            platform: "instagram",
            instagram_user_id: profile.user_id,
            username: profile.username,
            account_name: profile.name || profile.username,
            profile_picture_url: profile.profile_picture_url || "",
            access_token: longLivedData.access_token,
            token_expires_at: new Date(
              Date.now() + (longLivedData.expires_in || 5184000) * 1000
            ).toISOString(),
            status: "connected",
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id,instagram_user_id" }
        );
      } catch (dbErr) {
        console.warn("[Instagram Controller] Supabase persistence warning:", dbErr.message);
      }
    }

    // 8. Set secure session cookie
    res.cookie("ig_session_id", sessionId, {
      httpOnly: true,
      secure: config.isProduction,
      sameSite: "lax",
      maxAge: 60 * 24 * 3600 * 1000, // 60 days
    });

    // 9. Redirect back to frontend dashboard with confirmation and session token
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
 * Retrieves the currently connected Instagram account for the user's session.
 * GET /api/instagram/account
 */
export const getConnectedAccount = async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const sessionId = req.query.session_id || cookies.ig_session_id;

    let account = sessionId ? instagramService.getConnectedAccount(sessionId) : null;

    // Check Supabase if not in memory session
    if (!account && isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdminClient();
        const { data: supaAccount } = await supabase
          .from("instagram_accounts")
          .select("id, user_id, platform, instagram_user_id, username, account_name, profile_picture_url, status, token_expires_at, created_at, updated_at")
          .eq("user_id", "00000000-0000-0000-0000-000000000001")
          .eq("status", "connected")
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (supaAccount) {
          account = supaAccount;
        }
      } catch (dbErr) {
        console.warn("[Instagram Controller] Supabase query notice:", dbErr.message);
      }
    }

    if (!account) {
      return res.status(200).json({
        success: true,
        connected: false,
        account: null,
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

    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdminClient();
        await supabase
          .from("instagram_accounts")
          .update({
            status: "disconnected",
            access_token: "",
            updated_at: new Date().toISOString(),
          })
          .eq("user_id", "00000000-0000-0000-0000-000000000001");
      } catch (dbErr) {
        console.warn("[Instagram Controller] Supabase disconnect warning:", dbErr.message);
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
export const publishVideo = async (req, res, next) => {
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
