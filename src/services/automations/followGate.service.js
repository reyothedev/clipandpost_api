import { config } from '../../config/env.js';
import { getConnectedInstagramAccountWithToken } from '../supabase/db.service.js';
import {
  isValidPublicToken,
  isValidHttpUrl,
  isInternalOrClipAndPostUrl,
  isRedirectLoopUrl,
} from '../supabase/linkInBioDb.service.js';

const MESSAGING_SCOPES = ['instagram_business_manage_messages', 'instagram_manage_messages'];
export const FOLLOW_GATE_UNLOCK_PREFIX = 'FOLLOW_GATE_UNLOCK:';
export const FOLLOW_GATE_POSTBACK_PREFIX = 'FOLLOW_GATE_VERIFY:';

const parseConfiguredScopes = () => {
  return String(config.instagram.scopes || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
};

/**
 * Queries Meta Graph API for granted permissions on the connected token when available.
 * Never assumes messaging/follower permissions are present unless explicitly verified.
 */
async function fetchGrantedPermissionsFromMeta(accessToken) {
  if (!accessToken) return { verified: false, permissions: [], error: 'No access token stored.' };

  try {
    const version = config.instagram.graphApiVersion || 'v21.0';
    const base = config.instagram.configId
      ? `https://graph.facebook.com/${version}/me/permissions`
      : `https://graph.instagram.com/${version}/me/permissions`;

    const res = await fetch(`${base}?access_token=${encodeURIComponent(accessToken)}`);
    const data = await res.json().catch(() => ({}));

    if (!res.ok || !Array.isArray(data.data)) {
      return {
        verified: false,
        permissions: [],
        error: data?.error?.message || `Meta permissions check returned HTTP ${res.status}.`,
      };
    }

    const granted = data.data
      .filter((p) => p.status === 'granted' && p.permission)
      .map((p) => p.permission);

    return { verified: true, permissions: granted, error: null };
  } catch (err) {
    return {
      verified: false,
      permissions: [],
      error: err.message || 'Unable to query Meta API permissions.',
    };
  }
}

/**
 * Verifies whether Follow to Continue (follower-status check via `is_user_follow_business`)
 * is supported for the authenticated user's connected Instagram account and granted scopes.
 */
export async function checkFollowGateCapability(userId, instagramAccountId = null) {
  const configuredScopes = parseConfiguredScopes();
  const hasMessagingScopeConfigured = configuredScopes.some((s) => MESSAGING_SCOPES.includes(s));

  const account = await getConnectedInstagramAccountWithToken(userId, instagramAccountId);
  if (!account) {
    return {
      supported: false,
      reason: 'NO_CONNECTED_ACCOUNT',
      apiField: 'is_user_follow_business',
      requiredPermissions: MESSAGING_SCOPES,
      configuredScopes,
      grantedPermissions: [],
      limitation:
        'Unavailable: Connect an Instagram Professional account with Messaging permissions to check follower status.',
    };
  }

  const metaPerms = await fetchGrantedPermissionsFromMeta(account.access_token);
  const hasLiveMessagingPermission =
    metaPerms.verified && metaPerms.permissions.some((p) => MESSAGING_SCOPES.includes(p));

  // When Facebook Login for Business (config_id) is active, permissions are managed
  // by the Meta Login Configuration rather than INSTAGRAM_SCOPES.
  const hasRequiredAccess = config.instagram.configId
    ? hasLiveMessagingPermission
    : hasMessagingScopeConfigured && hasLiveMessagingPermission;

  if (!hasRequiredAccess) {
    return {
      supported: false,
      reason: 'MISSING_MESSAGING_PERMISSION',
      apiField: 'is_user_follow_business',
      requiredPermissions: MESSAGING_SCOPES,
      configuredScopes,
      grantedPermissions: metaPerms.permissions,
      limitation:
        metaPerms.error ||
        "Unavailable: Meta's official follower-status check (User Profile API `is_user_follow_business`) requires the `instagram_business_manage_messages` (or `instagram_manage_messages`) permission and active DM user consent. Your connected account does not currently have Messaging permission granted, so Follow to Continue cannot verify followers or be activated.",
    };
  }

  return {
    supported: true,
    reason: null,
    apiField: 'is_user_follow_business',
    requiredPermissions: MESSAGING_SCOPES,
    configuredScopes,
    grantedPermissions: metaPerms.permissions,
    limitation:
      'Follower verification uses Meta User Profile API (`is_user_follow_business`) and requires active DM user consent.',
  };
}

/**
 * Queries Meta's official Instagram Messaging User Profile API to verify whether
 * an interacting user (by IGSID) follows the connected Instagram business account.
 * Never simulates or assumes follow status.
 */
export async function verifyFollowerStatus({ igsid, accessToken, fetchImpl = fetch }) {
  if (!igsid || !accessToken) {
    return {
      verified: false,
      isFollowing: null,
      code: 'MISSING_PARAMETERS',
      error: 'Instagram-scoped user ID (IGSID) and access token are required.',
    };
  }

  try {
    const version = config.instagram.graphApiVersion || 'v21.0';
    const host = config.instagram.configId ? 'https://graph.facebook.com' : 'https://graph.instagram.com';
    const url = new URL(`${host}/${version}/${encodeURIComponent(igsid)}`);
    url.searchParams.set('fields', 'is_user_follow_business,username');
    url.searchParams.set('access_token', accessToken);

    const res = await fetchImpl(url.toString());
    const data = await res.json().catch(() => ({}));

    if (!res.ok || data.error) {
      return {
        verified: false,
        isFollowing: null,
        code: data?.error?.code ? `META_${data.error.code}` : 'META_API_ERROR',
        error: data?.error?.message || `Meta User Profile API returned HTTP ${res.status}.`,
      };
    }

    if (typeof data.is_user_follow_business !== 'boolean') {
      return {
        verified: false,
        isFollowing: null,
        code: 'FOLLOWER_STATUS_UNAVAILABLE',
        error: 'Meta API did not return `is_user_follow_business` for this user.',
      };
    }

    return {
      verified: true,
      isFollowing: data.is_user_follow_business,
      username: data.username || null,
      code: null,
      error: null,
    };
  } catch (err) {
    return {
      verified: false,
      isFollowing: null,
      code: 'NETWORK_ERROR',
      error: err.message || 'Failed to reach Meta Graph API for follower verification.',
    };
  }
}

export function resolveInstagramProfileUrl(_followGate = {}, accountUsername = '') {
  const cleanUser = String(accountUsername || '').replace(/^@/, '').trim();
  return cleanUser ? `https://www.instagram.com/${cleanUser}/` : 'https://www.instagram.com/';
}

export function buildInitialIntroPayload({ automation }) {
  const followGate = automation?.followGate || automation?.trigger_config?.followGate || {};
  const text =
    String(automation?.reply_message ?? automation?.replyMessage ?? '').trim() ||
    String(followGate.initialMessage || '').trim() ||
    'Thanks for showing interest! Your link is just one tap away. 👇';
  const buttonTitle =
    String(automation?.button_label ?? automation?.buttonLabel ?? '').trim() ||
    String(followGate.initialButtonLabel || '').trim() ||
    'Get Link';

  return {
    attachment: {
      type: 'template',
      payload: {
        template_type: 'button',
        text,
        buttons: [
          {
            type: 'postback',
            title: buttonTitle,
            payload: `${FOLLOW_GATE_UNLOCK_PREFIX}${automation.id}`,
          },
        ],
      },
    },
  };
}

export function buildFollowPromptPayload({ automation, accountUsername = '' }) {
  const followGate = automation?.followGate || automation?.trigger_config?.followGate || {};
  const profileUrl = resolveInstagramProfileUrl(followGate, accountUsername || automation?.instagram_username);
  const text =
    String(followGate.followRequestMessage || '').trim() ||
    'Please follow our Instagram account first, then tap "I\'m Following" to continue.';
  const visitTitle = String(followGate.visitProfileLabel || '').trim() || 'Visit Profile';
  const followingTitle = String(followGate.imFollowingLabel || '').trim() || "I'm Following";

  return {
    attachment: {
      type: 'template',
      payload: {
        template_type: 'button',
        text,
        buttons: [
          {
            type: 'web_url',
            url: profileUrl,
            title: visitTitle,
          },
          {
            type: 'postback',
            title: followingTitle,
            payload: `${FOLLOW_GATE_POSTBACK_PREFIX}${automation.id}`,
          },
        ],
      },
    },
  };
}

export function buildEmailPromptPayload({ automation }) {
  const followGate = automation?.followGate || automation?.trigger_config?.followGate || {};
  const text =
    String(followGate.emailPromptMessage || '').trim() ||
    'Almost there! Reply with your best email address so I can send your exclusive access & link.';
  return { text };
}

export function buildAutomationPromotionalUrl({ automation, rawUrl }) {
  const cleaned = String(rawUrl || '').trim();
  if (!cleaned || !isValidHttpUrl(cleaned)) return '';
  if (isInternalOrClipAndPostUrl(cleaned) || isRedirectLoopUrl(cleaned)) {
    return cleaned;
  }

  const token = automation?.public_token || automation?.publicToken || '';
  if (!isValidPublicToken(token)) {
    return cleaned;
  }

  const baseUrl = String(config.frontendUrl || 'http://localhost:3000').replace(/\/+$/, '');
  return `${baseUrl}/go/${encodeURIComponent(token)}`;
}

export function buildGatedSuccessPayload({ automation, couponCode = null, promotionalUrl = null }) {
  const followGate = automation?.followGate || automation?.trigger_config?.followGate || {};
  const codeLine = couponCode ? `Your personal code: ${couponCode}` : '';
  const parts = [
    String(followGate.postFollowMessage || '').trim(),
    String(followGate.gatedContent || '').trim(),
    codeLine,
  ].filter(Boolean);
  const text = parts.join('\n\n') || 'Thanks for following!';
  const rawUrl =
    String(automation?.button_url ?? automation?.buttonUrl ?? '').trim() ||
    String(followGate.gatedButtonUrl || '').trim();
  const url = promotionalUrl || buildAutomationPromotionalUrl({ automation, rawUrl });
  const label =
    String(automation?.button_label ?? automation?.buttonLabel ?? '').trim() ||
    String(followGate.gatedButtonLabel || '').trim() ||
    'Get Link';

  if (label && url) {
    return {
      attachment: {
        type: 'template',
        payload: {
          template_type: 'button',
          text,
          buttons: [
            {
              type: 'web_url',
              url,
              title: label,
            },
          ],
        },
      },
    };
  }

  return { text };
}

export function buildStandardReplyPayload({ automation, promotionalUrl = null }) {
  const text =
    String(automation?.reply_message ?? automation?.replyMessage ?? '').trim() ||
    'Thanks for reaching out!';
  const label = String(automation?.button_label ?? automation?.buttonLabel ?? '').trim();
  const rawUrl = String(automation?.button_url ?? automation?.buttonUrl ?? '').trim();
  const url = promotionalUrl || buildAutomationPromotionalUrl({ automation, rawUrl });

  if (label && url) {
    return {
      attachment: {
        type: 'template',
        payload: {
          template_type: 'button',
          text,
          buttons: [
            {
              type: 'web_url',
              url,
              title: label,
            },
          ],
        },
      },
    };
  }

  return { text };
}

/**
 * Ensures the connected Instagram Professional account is subscribed to Meta
 * `comments` and `messages` webhooks via `POST /{ig-user-id}/subscribed_apps`.
 */
export async function ensureInstagramWebhookSubscription({
  userId,
  igAccountId,
  accessToken,
  fetchImpl = fetch,
} = {}) {
  try {
    let targetAccountId = igAccountId;
    let token = accessToken;

    if ((!targetAccountId || !token) && userId) {
      const account = await getConnectedInstagramAccountWithToken(userId, targetAccountId || null);
      targetAccountId = targetAccountId || account?.instagram_user_id;
      token = token || account?.access_token;
    }

    if (!targetAccountId || !token) {
      return { subscribed: false, error: 'Missing Instagram account ID or access token.' };
    }

    const version = config.instagram.graphApiVersion || 'v21.0';
    const host = config.instagram.configId ? 'https://graph.facebook.com' : 'https://graph.instagram.com';
    const url = `${host}/${version}/${encodeURIComponent(targetAccountId)}/subscribed_apps?subscribed_fields=comments,messages,messaging_postbacks&access_token=${encodeURIComponent(token)}`;

    const res = await fetchImpl(url, { method: 'POST' });
    const data = await res.json().catch(() => ({}));

    if (!res.ok || data.error) {
      const errMsg = data?.error?.message || `Meta subscribed_apps returned HTTP ${res.status}.`;
      console.warn('[Instagram Webhook] subscribed_apps warning:', errMsg);
      return { subscribed: false, error: errMsg };
    }

    console.log(`[Instagram Webhook] Subscribed account ${targetAccountId} to comments,messages,messaging_postbacks.`);
    return { subscribed: Boolean(data.success), error: null };
  } catch (err) {
    console.warn('[Instagram Webhook] subscribed_apps exception:', err.message);
    return { subscribed: false, error: err.message };
  }
}

export function pickCommentReplyText(automation) {
  const list = Array.isArray(automation?.trigger_config?.commentReplies)
    ? automation.trigger_config.commentReplies
        .map((r) => String(r || '').trim())
        .filter(Boolean)
    : [];
  if (list.length === 0) return null;
  const idx = Math.floor(Math.random() * list.length);
  return list[idx];
}

/**
 * Replies publicly to an Instagram post comment via Meta Graph API.
 */
export async function replyToInstagramComment({
  commentId,
  accessToken,
  message,
  fetchImpl = fetch,
}) {
  if (!commentId || !accessToken || !message) {
    return { replied: false, replyId: null, error: 'Missing comment reply parameters.' };
  }

  try {
    const version = config.instagram.graphApiVersion || 'v21.0';
    const host = config.instagram.configId ? 'https://graph.facebook.com' : 'https://graph.instagram.com';
    const url = `${host}/${version}/${encodeURIComponent(commentId)}/replies`;
    const body = new URLSearchParams({
      message: String(message).trim(),
      access_token: accessToken,
    });

    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      return {
        replied: false,
        replyId: null,
        error: data?.error?.message || `Comment reply failed (HTTP ${res.status}).`,
      };
    }

    return { replied: true, replyId: data.id || null, error: null };
  } catch (err) {
    return { replied: false, replyId: null, error: err.message };
  }
}

export async function sendInstagramDirectMessage({
  igAccountId,
  accessToken,
  recipient,
  message,
  fetchImpl = fetch,
}) {
  if (!igAccountId || !accessToken || !recipient || !message) {
    return {
      sent: false,
      code: 'MISSING_SEND_PARAMS',
      error: 'Missing Instagram account ID, access token, recipient, or message payload.',
    };
  }

  try {
    const version = config.instagram.graphApiVersion || 'v21.0';
    const host = config.instagram.configId ? 'https://graph.facebook.com' : 'https://graph.instagram.com';
    const url = `${host}/${version}/${encodeURIComponent(igAccountId)}/messages`;

    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ recipient, message }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      return {
        sent: false,
        code: data?.error?.code ? `META_${data.error.code}` : 'META_SEND_FAILED',
        error: data?.error?.message || `Failed to send Instagram message (HTTP ${res.status}).`,
      };
    }

    return {
      sent: true,
      messageId: data.message_id || data.id || null,
      error: null,
    };
  } catch (err) {
    return {
      sent: false,
      code: 'NETWORK_ERROR',
      error: err.message || 'Network error while sending Instagram DM.',
    };
  }
}

/**
 * Evaluates an automation's reply flow with optional Follow to Continue gating.
 * If disabled, proceeds with the normal automation reply.
 * If enabled, checks Meta follower status and withholds gated content unless verified true.
 */
export async function evaluateFollowGateFlow({ automation, igsid, userId }) {
  const followGate = automation?.followGate || automation?.triggerConfig?.followGate || {};
  if (!followGate.enabled) {
    return {
      action: 'send_normal_reply',
      gatedContentSent: false,
      message: automation?.replyMessage || '',
      buttonLabel: automation?.buttonLabel || '',
      buttonUrl: automation?.buttonUrl || '',
    };
  }

  const targetAccountId =
    automation?.instagramAccountId || automation?.instagram_account_id || null;
  const capability = await checkFollowGateCapability(userId, targetAccountId);
  if (!capability.supported) {
    return {
      action: 'blocked',
      gatedContentSent: false,
      error: capability.limitation,
    };
  }

  const account = await getConnectedInstagramAccountWithToken(userId, targetAccountId);
  const check = await verifyFollowerStatus({
    igsid,
    accessToken: account?.access_token,
  });

  if (!check.verified) {
    return {
      action: 'unavailable',
      gatedContentSent: false,
      error: check.error,
      code: check.code,
    };
  }

  if (!check.isFollowing) {
    return {
      action: 'send_follow_request',
      gatedContentSent: false,
      message: followGate.followRequestMessage || '',
    };
  }

  return {
    action: 'send_gated_content',
    gatedContentSent: true,
    message: followGate.postFollowMessage || '',
    gatedContent: followGate.gatedContent || '',
    buttonLabel: followGate.gatedButtonLabel || '',
    buttonUrl: followGate.gatedButtonUrl || '',
  };
}
