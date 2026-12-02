import crypto from "crypto";
import { config } from "../config/env.js";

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
  const randomHex = crypto.randomBytes(16).toString("hex");
  const timestamp = Date.now().toString();
  const secret = config.instagram.appSecret || "clipandpost_oauth_secret";
  const hmac = crypto
    .createHmac("sha256", secret)
    .update(`${randomHex}.${timestamp}`)
    .digest("hex");
  return `${randomHex}.${timestamp}.${hmac}`;
};

/**
 * Validates the OAuth state token returned by Instagram against stored states or cryptographic signature.
 * @param {string} state
 * @param {string} [cookieState]
 * @returns {boolean}
 */
export const validateOAuthState = (state, cookieState = null) => {
  if (!state || typeof state !== "string") return false;

  // 1. If cookieState was provided, it MUST match state
  if (cookieState) {
    if (state !== cookieState) return false;
    return true;
  }

  // 2. Validate HMAC signature and expiration timestamp (15 minutes)
  const parts = state.split(".");
  if (parts.length === 3) {
    const [randomHex, timestampStr, signature] = parts;
    const timestamp = parseInt(timestampStr, 10);
    if (!isNaN(timestamp) && Date.now() - timestamp <= 15 * 60 * 1000) {
      const secret = config.instagram.appSecret || "clipandpost_oauth_secret";
      const expectedHmac = crypto
        .createHmac("sha256", secret)
        .update(`${randomHex}.${timestampStr}`)
        .digest("hex");

      try {
        if (
          crypto.timingSafeEqual(
            Buffer.from(signature, "hex"),
            Buffer.from(expectedHmac, "hex"),
          )
        ) {
          return true;
        }
      } catch {
        // continue to legacy check
      }
    }
  }

  // 3. Fallback to memory store check
  const entry = stateStore.get(state);
  if (entry) {
    stateStore.delete(state);
    return entry.expiresAt >= Date.now();
  }

  return false;
};

/**
 * Builds the official Meta / Instagram OAuth authorization URL.
 * Uses Business Login for Instagram (Instagram API with Instagram Login).
 *
 * @param {string} state - CSRF state token
 * @returns {string} The full authorization URL
 */
/**
 * Builds the official Meta / Instagram OAuth authorization URL.
 * Supports both:
 * 1. Facebook Login for Business with Login Configuration (config_id)
 * 2. Standalone Business Login for Instagram (Instagram API with Instagram Login)
 *
 * @param {string} state - CSRF state token
 * @returns {string} The full authorization URL
 */
export const buildAuthorizationUrl = (state) => {
  if (!isInstagramConfigured()) {
    throw new Error(
      "Instagram App ID or App Secret is not configured in backend environment variables (INSTAGRAM_APP_ID / INSTAGRAM_APP_SECRET).",
    );
  }

  const { appId, configId, redirectUri, scopes } = config.instagram;

  // If a Meta Login Configuration ID is provided, use Facebook Login for Business dialog
  if (configId) {
    const params = new URLSearchParams({
      client_id: appId,
      config_id: configId,
      redirect_uri: redirectUri,
      response_type: "code",
      override_default_response_type: "true",
      state,
      prompt: "login",
    });

    return `https://www.facebook.com/dialog/oauth?${params.toString()}`;
  }

  // Standard Instagram Login
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: scopes,
    state,
  });

  return `https://api.instagram.com/oauth/authorize?${params.toString()}`;
};

/**
 * Exchanges the temporary authorization code for an Access Token.
 * Supports both Facebook Graph API (for config_id) and api.instagram.com.
 *
 * @param {string} rawCode - Authorization code from callback redirect
 * @returns {Promise<{ access_token: string, user_id?: string }>}
 */
export const exchangeCodeForToken = async (rawCode) => {
  if (!rawCode) {
    throw new Error("Authorization code is required for token exchange.");
  }

  // Instagram sometimes appends '#_' to the redirect URI query parameter
  const code = rawCode.replace(/#_$/, "");
  const { appId, appSecret, configId, redirectUri } = config.instagram;

  // 1. If using Facebook Login for Business with config_id
  if (configId) {
    const url = new URL("https://graph.facebook.com/v21.0/oauth/access_token");
    url.searchParams.set("client_id", appId);
    url.searchParams.set("client_secret", appSecret);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("code", code);

    const response = await fetch(url.toString(), {
      method: "GET",
    });

    const data = await response.json();

    if (!response.ok || data.error) {
      const errorMsg =
        data.error?.message ||
        `Facebook Graph token exchange failed with status ${response.status}`;
      throw new Error(errorMsg);
    }

    return {
      access_token: data.access_token,
      token_type: data.token_type || "bearer",
    };
  }

  // 2. Standalone Instagram OAuth token endpoint
  const formBody = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
    code,
  });

  const response = await fetch("https://api.instagram.com/oauth/access_token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: formBody.toString(),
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
    user_id: String(data.user_id),
  };
};

/**
 * Exchanges a token for a long-lived token (60 days).
 *
 * @param {string} shortLivedToken
 * @returns {Promise<{ access_token: string, token_type: string, expires_in: number }>}
 */
export const getLongLivedToken = async (shortLivedToken) => {
  const { appId, appSecret, configId } = config.instagram;

  if (configId) {
    try {
      const params = new URLSearchParams({
        grant_type: "fb_exchange_token",
        client_id: appId,
        client_secret: appSecret,
        fb_exchange_token: shortLivedToken,
      });

      const response = await fetch(
        `https://graph.facebook.com/v21.0/oauth/access_token?${params.toString()}`,
      );
      const data = await response.json();

      if (response.ok && data.access_token) {
        return {
          access_token: data.access_token,
          token_type: data.token_type || "bearer",
          expires_in: data.expires_in || 5184000, // 60 days
        };
      }
    } catch (err) {
      console.warn(
        "[Instagram Service] Long-lived FB token exchange notice:",
        err.message,
      );
    }

    return {
      access_token: shortLivedToken,
      token_type: "bearer",
      expires_in: 5184000,
    };
  }

  // Standard Instagram Graph exchange
  const params = new URLSearchParams({
    grant_type: "ig_exchange_token",
    client_secret: appSecret,
    access_token: shortLivedToken,
  });

  const response = await fetch(
    `https://graph.instagram.com/access_token?${params.toString()}`,
  );

  const data = await response.json();

  if (!response.ok || data.error) {
    console.warn(
      "[Instagram Service] Long-lived token exchange notice:",
      data.error?.message || response.statusText,
    );
    return {
      access_token: shortLivedToken,
      token_type: "bearer",
      expires_in: 3600, // 1 hour default
    };
  }

  return {
    access_token: data.access_token,
    token_type: data.token_type || "bearer",
    expires_in: data.expires_in || 5184000, // 60 days in seconds
  };
};

/**
 * Retrieves basic profile information for the authenticated Instagram user node.
 * Uses multi-strategy discovery to support:
 * 1. Assigned Instagram Accounts (Facebook Login for Business / config_id)
 * 2. Instagram accounts linked to Facebook Pages
 * 3. Direct Instagram Graph API (/me)
 *
 * @param {string} accessToken
 * @returns {Promise<{ id: string, user_id: string, username: string, name?: string, account_type?: string, profile_picture_url?: string }>}
 */
export const getInstagramProfile = async (accessToken) => {
  // Strategy 1: Check assigned_instagram_accounts from Facebook Login for Business
  try {
    const assignedRes = await fetch(
      `https://graph.facebook.com/v21.0/me/assigned_instagram_accounts?fields=id,username&access_token=${encodeURIComponent(accessToken)}`,
    );
    const assignedData = await assignedRes.json();

    if (
      assignedRes.ok &&
      Array.isArray(assignedData.data) &&
      assignedData.data.length > 0
    ) {
      const igUser = assignedData.data[0];

      // Query account details for profile picture and name
      try {
        const detailRes = await fetch(
          `https://graph.facebook.com/v21.0/${igUser.id}?fields=id,username,name,profile_picture_url&access_token=${encodeURIComponent(accessToken)}`,
        );
        const detailData = await detailRes.json();
        if (detailRes.ok && detailData.username) {
          return {
            id: detailData.id,
            user_id: detailData.id,
            username: detailData.username,
            name: detailData.name || detailData.username,
            account_type: "BUSINESS",
            profile_picture_url: detailData.profile_picture_url || "",
          };
        }
      } catch {
        // Fallback to basic assigned data
      }

      return {
        id: igUser.id,
        user_id: igUser.id,
        username: igUser.username,
        name: igUser.username,
        account_type: "BUSINESS",
        profile_picture_url: "",
      };
    }
  } catch (err) {
    console.warn(
      "[Instagram Service] assigned_instagram_accounts check notice:",
      err.message,
    );
  }

  // Strategy 2: Check Facebook Pages with linked instagram_business_account
  try {
    const pagesRes = await fetch(
      `https://graph.facebook.com/v21.0/me/accounts?fields=id,name,instagram_business_account{id,username,name,profile_picture_url}&access_token=${encodeURIComponent(accessToken)}`,
    );
    const pagesData = await pagesRes.json();

    if (pagesRes.ok && Array.isArray(pagesData.data)) {
      for (const page of pagesData.data) {
        if (page.instagram_business_account?.username) {
          const ig = page.instagram_business_account;
          return {
            id: ig.id,
            user_id: ig.id,
            username: ig.username,
            name: ig.name || page.name,
            account_type: "BUSINESS",
            profile_picture_url: ig.profile_picture_url || "",
          };
        }
      }
    }
  } catch (err) {
    console.warn(
      "[Instagram Service] Pages accounts check notice:",
      err.message,
    );
  }

  // Strategy 3: Check /me with instagram_business_account
  try {
    const meRes = await fetch(
      `https://graph.facebook.com/v21.0/me?fields=id,name,instagram_business_account{id,username,name,profile_picture_url}&access_token=${encodeURIComponent(accessToken)}`,
    );
    const meData = await meRes.json();

    if (meRes.ok && meData.instagram_business_account?.username) {
      const ig = meData.instagram_business_account;
      return {
        id: ig.id,
        user_id: ig.id,
        username: ig.username,
        name: ig.name || meData.name,
        account_type: "BUSINESS",
        profile_picture_url: ig.profile_picture_url || "",
      };
    }
  } catch (err) {
    console.warn(
      "[Instagram Service] /me instagram_business_account notice:",
      err.message,
    );
  }

  // Strategy 4: Direct Instagram Graph API (/me)
  const igParams = new URLSearchParams({
    fields: "id,user_id,username,name,account_type,profile_picture_url",
    access_token: accessToken,
  });

  const response = await fetch(
    `https://graph.instagram.com/v21.0/me?${igParams.toString()}`,
  );

  const data = await response.json();

  if (response.ok && data.username) {
    return {
      id: data.id,
      user_id: data.user_id || data.id,
      username: data.username,
      name: data.name || "",
      account_type: data.account_type || "PROFESSIONAL",
      profile_picture_url: data.profile_picture_url || "",
    };
  }

  // If all strategies failed
  const errorMsg =
    data.error?.message ||
    "No linked Instagram Professional account found for this Meta user. Please ensure your Instagram Creator/Business account is connected to your Meta Business Suite or Facebook Page.";
  throw new Error(errorMsg);
};

/**
 * Stores the authenticated Instagram account connection in a secure session.
 *
 * @param {Object} connectionData
 * @returns {string} sessionId
 */
export const createConnectionSession = (connectionData) => {
  const sessionId = crypto.randomUUID();
  const expiresAt =
    Date.now() + (connectionData.expiresInSeconds || 60 * 24 * 3600) * 1000;

  sessionStore.set(sessionId, {
    ...connectionData,
    sessionId,
    connectedAt: new Date().toISOString(),
    expiresAt,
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
    status: "connected",
  };
};

/**
 * Publishes an Instagram Reel via Meta Graph API.
 * Performs the official 3-step publishing pipeline:
 * 1. Initialize Media Container (POST /{ig_user_id}/media with media_type=REELS)
 * 2. Poll Container Status (GET /{container_id}) until status_code=FINISHED
 * 3. Publish Container (POST /{ig_user_id}/media_publish)
 *
 * @param {string} sessionId
 * @param {{ videoUrl: string, caption?: string }} params
 * @returns {Promise<{ mediaId: string, containerId: string, permalink?: string, publishedAt: string }>}
 */
// export const publishReel = async (sessionId, { videoUrl, caption = '' }) => {
//   if (!sessionId) {
//     throw new Error('Missing session ID. Please connect your Instagram account first.');
//   }

//   const session = sessionStore.get(sessionId);
//   if (!session || !session.access_token || !session.instagram_user_id) {
//     throw new Error('No active Instagram connection found. Please connect your account first.');
//   }

//   if (!videoUrl || !/^https?:\/\/.+/i.test(videoUrl.trim())) {
//     throw new Error('A valid, publicly accessible HTTP/HTTPS video URL is required.');
//   }

//   const { access_token: accessToken, instagram_user_id: igUserId } = session;

//   // Step 1: Initialize Reel Container
//   const containerParams = new URLSearchParams({
//     media_type: 'REELS',
//     video_url: videoUrl.trim(),
//     caption: caption || '',
//     share_to_feed: 'true',
//     access_token: accessToken
//   });

//   const createContainerRes = await fetch(
//     `https://graph.facebook.com/v21.0/${igUserId}/media`,
//     {
//       method: 'POST',
//       headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
//       body: containerParams.toString()
//     }
//   );

//   const containerData = await createContainerRes.json();

//   if (!createContainerRes.ok || containerData.error || !containerData.id) {
//     const errorMsg =
//       containerData.error?.message ||
//       containerData.error?.error_user_msg ||
//       `Failed to initialize media container on Instagram (Status ${createContainerRes.status})`;
//     throw new Error(errorMsg);
//   }

//   const containerId = containerData.id;

//   // Step 2: Poll Container Status until FINISHED
//   let isReady = false;
//   let attempts = 0;
//   const maxAttempts = 35; // 35 * 2.5s = ~87 seconds
//   const delayMs = 2500;

//   while (!isReady && attempts < maxAttempts) {
//     await new Promise((resolve) => setTimeout(resolve, delayMs));
//     attempts++;

//     const statusRes = await fetch(
//       `https://graph.facebook.com/v21.0/${containerId}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`
//     );
//     const statusData = await statusRes.json();

//     if (statusRes.ok && statusData.status_code) {
//       if (statusData.status_code === 'FINISHED') {
//         isReady = true;
//         break;
//       }
//       if (statusData.status_code === 'ERROR') {
//         throw new Error(
//           statusData.status ||
//           statusData.error_message ||
//           'Instagram rejected the video file during processing. Ensure the video is MP4/MOV with H.264 video and AAC audio between 3 to 90 seconds.'
//         );
//       }
//       if (statusData.status_code === 'EXPIRED') {
//         throw new Error('Media container expired on Instagram servers.');
//       }
//     }
//   }

//   if (!isReady) {
//     throw new Error(
//       'Instagram media processing timed out. Instagram servers took too long to download the video from the provided URL. Ensure the URL is directly accessible.'
//     );
//   }

//   // Step 3: Publish the Container
//   const publishParams = new URLSearchParams({
//     creation_id: containerId,
//     access_token: accessToken
//   });

//   const publishRes = await fetch(
//     `https://graph.facebook.com/v21.0/${igUserId}/media_publish`,
//     {
//       method: 'POST',
//       headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
//       body: publishParams.toString()
//     }
//   );

//   const publishData = await publishRes.json();

//   if (!publishRes.ok || publishData.error || !publishData.id) {
//     const errorMsg =
//       publishData.error?.message ||
//       publishData.error?.error_user_msg ||
//       `Failed to publish media container to Instagram (Status ${publishRes.status})`;
//     throw new Error(errorMsg);
//   }

//   const mediaId = publishData.id;

//   // Query permalink for direct link to published Reel
//   let permalink = null;
//   try {
//     const mediaRes = await fetch(
//       `https://graph.facebook.com/v21.0/${mediaId}?fields=id,permalink&access_token=${encodeURIComponent(accessToken)}`
//     );
//     const mediaInfo = await mediaRes.json();
//     if (mediaRes.ok && mediaInfo.permalink) {
//       permalink = mediaInfo.permalink;
//     }
//   } catch {
//     // Non-critical
//   }

//   return {
//     mediaId,
//     containerId,
//     permalink,
//     publishedAt: new Date().toISOString()
//   };
// };

export const publishReel = async (sessionId, { videoUrl, caption = "" }) => {
  if (!sessionId) {
    throw new Error(
      "Missing session ID. Please connect your Instagram account first.",
    );
  }

  const session = sessionStore.get(sessionId);

  if (!session?.access_token || !session?.instagram_user_id) {
    throw new Error(
      "No active Instagram connection found. Please connect your account first.",
    );
  }

  if (!videoUrl || !/^https?:\/\/.+/i.test(videoUrl.trim())) {
    throw new Error(
      "A valid, publicly accessible HTTP/HTTPS video URL is required.",
    );
  }

  const { access_token: accessToken, instagram_user_id: igUserId } = session;
  const baseUrl = `https://graph.facebook.com/v21.0`;

  // Step 1: Create Instagram Reel container
  const containerParams = new URLSearchParams({
    media_type: "REELS",
    video_url: videoUrl.trim(),
    caption,
    share_to_feed: "true",
    access_token: accessToken,
  });

  const createContainerRes = await fetch(`${baseUrl}/${igUserId}/media`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: containerParams.toString(),
  });

  const containerData = await createContainerRes.json();

  if (!createContainerRes.ok || containerData.error || !containerData.id) {
    console.error("[Instagram Container Creation Failed]", {
      httpStatus: createContainerRes.status,
      response: containerData,
    });

    throw new Error(
      `Instagram container creation failed: ${JSON.stringify(containerData.error || containerData)}`,
    );
  }

  const containerId = containerData.id;

  console.log("[Instagram Container Created]", { containerId });

  // Step 2: Poll Instagram processing status
  let isReady = false;
  let attempts = 0;

  const maxAttempts = 60;
  const delayMs = 5000;

  while (!isReady && attempts < maxAttempts) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    attempts++;

    const statusRes = await fetch(
      `${baseUrl}/${containerId}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`,
    );

    const statusData = await statusRes.json();

    console.log("[Instagram Container Status]", {
      containerId,
      attempt: attempts,
      httpStatus: statusRes.status,
      response: statusData,
    });

    if (!statusRes.ok || statusData.error) {
      throw new Error(
        `Instagram status request failed: ${JSON.stringify(statusData.error || statusData)}`,
      );
    }

    switch (statusData.status_code) {
      case "FINISHED":
        isReady = true;
        break;

      case "ERROR":
        console.error("[Instagram Processing Failed]", {
          containerId,
          response: statusData,
        });

        throw new Error(
          `Instagram media processing failed: ${JSON.stringify(statusData)}`,
        );

      case "EXPIRED":
        throw new Error(
          `Instagram media container expired: ${JSON.stringify(statusData)}`,
        );

      case "IN_PROGRESS":
      case "PUBLISHED":
        break;

      default:
        console.warn("[Instagram Unknown Container Status]", {
          containerId,
          response: statusData,
        });
        break;
    }
  }

  if (!isReady) {
    throw new Error(
      `Instagram media processing timed out after ${(maxAttempts * delayMs) / 1000} seconds. Container ID: ${containerId}`,
    );
  }

  console.log("[Instagram Container Ready]", { containerId });

  // Step 3: Publish Reel
  const publishParams = new URLSearchParams({
    creation_id: containerId,
    access_token: accessToken,
  });

  const publishRes = await fetch(`${baseUrl}/${igUserId}/media_publish`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: publishParams.toString(),
  });

  const publishData = await publishRes.json();

  if (!publishRes.ok || publishData.error || !publishData.id) {
    console.error("[Instagram Publish Failed]", {
      containerId,
      httpStatus: publishRes.status,
      response: publishData,
    });

    throw new Error(
      `Instagram publishing failed: ${JSON.stringify(publishData.error || publishData)}`,
    );
  }

  const mediaId = publishData.id;

  console.log("[Instagram Reel Published]", {
    containerId,
    mediaId,
  });

  // Step 4: Retrieve published Reel permalink
  let permalink = null;

  try {
    const mediaRes = await fetch(
      `${baseUrl}/${mediaId}?fields=id,permalink&access_token=${encodeURIComponent(accessToken)}`,
    );

    const mediaInfo = await mediaRes.json();

    if (mediaRes.ok && mediaInfo.permalink) {
      permalink = mediaInfo.permalink;
    } else {
      console.warn("[Instagram Permalink Retrieval Failed]", mediaInfo);
    }
  } catch (error) {
    console.warn("[Instagram Permalink Error]", error.message);
  }

  return {
    mediaId,
    containerId,
    permalink,
    publishedAt: new Date().toISOString(),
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
  publishReel,
  removeConnectionSession,
};
