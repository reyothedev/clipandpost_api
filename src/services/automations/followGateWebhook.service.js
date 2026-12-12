import {
  FOLLOW_GATE_UNLOCK_PREFIX,
  FOLLOW_GATE_POSTBACK_PREFIX,
  checkFollowGateCapability,
  verifyFollowerStatus,
  buildInitialIntroPayload,
  buildFollowPromptPayload,
  buildGatedSuccessPayload,
  sendInstagramDirectMessage,
} from './followGate.service.js';
import { getConnectedInstagramAccountWithToken } from '../supabase/db.service.js';
import {
  getVerificationRecord,
  upsertVerificationRecord,
  findActiveFollowGateCommentAutomations,
  getAutomationByIdForWebhook,
} from '../supabase/followGateDb.service.js';

const INTERACTION_TTL_MS = 24 * 60 * 60 * 1000;

function doesCommentMatchAutomation(automation, commentData) {
  const cfg = automation?.trigger_config || {};
  if (cfg.postScope === 'specific' && cfg.postReference) {
    const ref = String(cfg.postReference).trim();
    const mediaId = String(commentData?.media?.id || '');
    const permalink = String(commentData?.media?.permalink || '');
    if (ref && ref !== mediaId && (!permalink || !permalink.includes(ref))) {
      return false;
    }
  }

  if (cfg.commentMatchMode === 'keywords' && Array.isArray(cfg.keywords) && cfg.keywords.length > 0) {
    const text = String(commentData?.text || '').toLowerCase();
    return cfg.keywords.some((kw) => text.includes(String(kw).trim().toLowerCase()));
  }

  return true;
}

function parsePostbackPayload(payload) {
  if (payload.startsWith(FOLLOW_GATE_UNLOCK_PREFIX)) {
    return {
      interactionType: 'unlock_link',
      automationId: payload.slice(FOLLOW_GATE_UNLOCK_PREFIX.length).trim(),
    };
  }
  if (payload.startsWith(FOLLOW_GATE_POSTBACK_PREFIX)) {
    return {
      interactionType: 'im_following',
      automationId: payload.slice(FOLLOW_GATE_POSTBACK_PREFIX.length).trim(),
    };
  }
  return null;
}

/**
 * Step 1: When someone comments on a configured post, immediately send the
 * configurable introductory DM with an "Unlock Link" button.
 * Does NOT perform follower verification before sending this first DM.
 */
export async function processCommentFollowGate({
  instagramAccountId,
  commentData,
  deps = {},
}) {
  const commenterId = commentData?.from?.id;
  const commentId = commentData?.id;
  if (!instagramAccountId || !commenterId || !commentId) {
    return { handled: false, reason: 'INVALID_COMMENT_EVENT' };
  }

  const findAutomations = deps.findAutomations || findActiveFollowGateCommentAutomations;
  const getAccountToken = deps.getAccountToken || getConnectedInstagramAccountWithToken;
  const getVerification = deps.getVerification || getVerificationRecord;
  const upsertVerification = deps.upsertVerification || upsertVerificationRecord;
  const sendDm = deps.sendDm || sendInstagramDirectMessage;

  const automations = await findAutomations(instagramAccountId);
  const matched = automations.find((auto) => doesCommentMatchAutomation(auto, commentData));
  if (!matched) {
    return { handled: false, reason: 'NO_MATCHING_AUTOMATION' };
  }

  const existing = await getVerification(matched.id, commenterId);
  if (existing?.status === 'completed' && existing?.delivered_at) {
    return { handled: true, action: 'already_delivered', gatedContentSent: false };
  }

  const account = await getAccountToken(matched.user_id);
  if (!account?.access_token) {
    return { handled: false, reason: 'MISSING_ACCESS_TOKEN' };
  }

  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + INTERACTION_TTL_MS).toISOString();
  const introMessage = buildInitialIntroPayload({ automation: matched });

  const sendRes = await sendDm({
    igAccountId: instagramAccountId,
    accessToken: account.access_token,
    recipient: { comment_id: commentId },
    message: introMessage,
  });

  await upsertVerification({
    automationId: matched.id,
    userId: matched.user_id,
    instagramAccountId,
    igScopedUserId: commenterId,
    igUsername: commentData?.from?.username || null,
    status: sendRes.sent ? 'pending' : 'error',
    retryCount: existing?.retry_count || 0,
    lastCheckedAt: null,
    lastErrorCode: sendRes.sent ? null : sendRes.code,
    lastErrorMessage: sendRes.sent ? null : sendRes.error,
    expiresAt: expiresIso,
  });

  return {
    handled: sendRes.sent,
    action: 'send_initial_dm',
    gatedContentSent: false,
    error: sendRes.error || null,
  };
}

/**
 * Steps 2 & 3: Handles both "Unlock Link" and "I'm Following" postback clicks.
 * Verifies follower status via Meta's official API, never treats a click as proof,
 * prevents duplicate gated link deliveries, and allows retries when not following.
 */
export async function processFollowGatePostback({
  instagramAccountId,
  messagingEvent,
  deps = {},
}) {
  const senderId = messagingEvent?.sender?.id;
  const payload = String(messagingEvent?.postback?.payload || '');
  const parsed = senderId ? parsePostbackPayload(payload) : null;

  if (!parsed) {
    return { handled: false, reason: 'UNRELATED_POSTBACK' };
  }
  if (!parsed.automationId) {
    return { handled: false, reason: 'INVALID_POSTBACK_PAYLOAD' };
  }

  const getAutomation = deps.getAutomation || getAutomationByIdForWebhook;
  const getVerification = deps.getVerification || getVerificationRecord;
  const upsertVerification = deps.upsertVerification || upsertVerificationRecord;
  const checkCapability = deps.checkCapability || checkFollowGateCapability;
  const getAccountToken = deps.getAccountToken || getConnectedInstagramAccountWithToken;
  const verifyFollower = deps.verifyFollower || verifyFollowerStatus;
  const sendDm = deps.sendDm || sendInstagramDirectMessage;

  const automation = await getAutomation(parsed.automationId);
  if (!automation || automation.status !== 'active' || !automation?.trigger_config?.followGate?.enabled) {
    return { handled: false, reason: 'AUTOMATION_INACTIVE_OR_MISSING' };
  }

  const existing = await getVerification(automation.id, senderId);
  if (existing?.status === 'completed' && existing?.delivered_at) {
    return { handled: true, action: 'already_delivered', gatedContentSent: false };
  }

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  if (existing?.expires_at && new Date(existing.expires_at).getTime() < now) {
    await upsertVerification({
      automationId: automation.id,
      userId: automation.user_id,
      instagramAccountId: instagramAccountId || automation.instagram_account_id,
      igScopedUserId: senderId,
      status: 'expired',
      retryCount: existing.retry_count || 0,
      lastCheckedAt: nowIso,
      lastErrorCode: 'INTERACTION_EXPIRED',
      lastErrorMessage: 'Follow verification window expired.',
      expiresAt: existing.expires_at,
    });
    return { handled: true, action: 'expired', gatedContentSent: false };
  }

  const capability = await checkCapability(automation.user_id);
  if (!capability.supported) {
    return { handled: false, reason: capability.reason || 'UNSUPPORTED_CAPABILITY', error: capability.limitation };
  }

  const account = await getAccountToken(automation.user_id);
  if (!account?.access_token) {
    return { handled: false, reason: 'MISSING_ACCESS_TOKEN' };
  }

  const targetAccountId = instagramAccountId || automation.instagram_account_id || account.instagram_user_id;
  const followerCheck = await verifyFollower({
    igsid: senderId,
    accessToken: account.access_token,
  });

  if (!followerCheck.verified) {
    await upsertVerification({
      automationId: automation.id,
      userId: automation.user_id,
      instagramAccountId: targetAccountId,
      igScopedUserId: senderId,
      status: 'error',
      retryCount: (existing?.retry_count || 0) + 1,
      lastCheckedAt: nowIso,
      lastErrorCode: followerCheck.code,
      lastErrorMessage: followerCheck.error,
      expiresAt: existing?.expires_at || new Date(now + INTERACTION_TTL_MS).toISOString(),
    });
    return { handled: true, action: 'verification_unavailable', gatedContentSent: false, error: followerCheck.error };
  }

  if (followerCheck.isFollowing === true) {
    const successMessage = buildGatedSuccessPayload({ automation });
    const sendRes = await sendDm({
      igAccountId: targetAccountId,
      accessToken: account.access_token,
      recipient: { id: senderId },
      message: successMessage,
    });

    await upsertVerification({
      automationId: automation.id,
      userId: automation.user_id,
      instagramAccountId: targetAccountId,
      igScopedUserId: senderId,
      igUsername: followerCheck.username || existing?.ig_username || null,
      status: sendRes.sent ? 'completed' : 'error',
      retryCount: existing?.retry_count || 0,
      lastCheckedAt: nowIso,
      verifiedAt: nowIso,
      deliveredAt: sendRes.sent ? nowIso : null,
      lastErrorCode: sendRes.sent ? null : sendRes.code,
      lastErrorMessage: sendRes.sent ? null : sendRes.error,
      expiresAt: existing?.expires_at || new Date(now + INTERACTION_TTL_MS).toISOString(),
    });

    return { handled: true, action: 'send_gated_content', gatedContentSent: sendRes.sent };
  }

  const promptPayload = buildFollowPromptPayload({
    automation,
    accountUsername: account.username,
  });
  const promptRes = await sendDm({
    igAccountId: targetAccountId,
    accessToken: account.access_token,
    recipient: { id: senderId },
    message: promptPayload,
  });

  const nextRetryCount =
    parsed.interactionType === 'im_following'
      ? (existing?.retry_count || 0) + 1
      : existing?.retry_count || 0;

  await upsertVerification({
    automationId: automation.id,
    userId: automation.user_id,
    instagramAccountId: targetAccountId,
    igScopedUserId: senderId,
    igUsername: followerCheck.username || existing?.ig_username || null,
    status: 'pending',
    retryCount: nextRetryCount,
    lastCheckedAt: nowIso,
    lastErrorCode: promptRes.sent ? null : promptRes.code,
    lastErrorMessage: promptRes.sent ? null : promptRes.error,
    expiresAt: existing?.expires_at || new Date(now + INTERACTION_TTL_MS).toISOString(),
  });

  return {
    handled: promptRes.sent,
    action: 'send_follow_request',
    gatedContentSent: false,
    interactionType: parsed.interactionType,
  };
}

export const processImFollowingPostback = processFollowGatePostback;
