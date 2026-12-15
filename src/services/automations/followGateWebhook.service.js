import {
  FOLLOW_GATE_UNLOCK_PREFIX,
  FOLLOW_GATE_POSTBACK_PREFIX,
  checkFollowGateCapability,
  verifyFollowerStatus,
  buildInitialIntroPayload,
  buildFollowPromptPayload,
  buildEmailPromptPayload,
  buildGatedSuccessPayload,
  buildStandardReplyPayload,
  pickCommentReplyText,
  replyToInstagramComment,
  sendInstagramDirectMessage,
} from './followGate.service.js';
import { getConnectedInstagramAccountWithToken } from '../supabase/db.service.js';
import {
  getVerificationRecord,
  findLatestPendingVerificationForUser,
  upsertVerificationRecord,
  findActiveAutomationsByTrigger,
  getAutomationByIdForWebhook,
} from '../supabase/followGateDb.service.js';
import { ensureAutomationPublicToken } from '../supabase/automationsDb.service.js';
import {
  upsertAudienceContact,
  claimSingleUseCouponCode,
  recordDmConversationEvent,
} from '../supabase/crmDb.service.js';

const INTERACTION_TTL_MS = 24 * 60 * 60 * 1000;
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

function buildAutoTags(automation, ...extraTags) {
  const configured = automation?.trigger_config?.followGate?.autoTags || [];
  const nameSlug = String(automation?.name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '');
  const tags = [...configured, ...extraTags];
  if (nameSlug) tags.push(`topic-${nameSlug}`);
  return tags.filter(Boolean);
}

function safeUpsertContact(deps, payload) {
  const fn = deps.upsertContact || upsertAudienceContact;
  return fn(payload).catch((err) => {
    console.warn('[CRM] Non-fatal contact upsert error:', err.message);
    return null;
  });
}

function safeRecordEvent(deps, payload) {
  const fn = deps.recordEvent || recordDmConversationEvent;
  return fn(payload).catch(() => null);
}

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

function doesDmMatchAutomation(automation, messageText) {
  const cfg = automation?.trigger_config || {};
  const keywords = Array.isArray(cfg.keywords)
    ? cfg.keywords.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
    : [];
  if (keywords.length === 0) return true;

  const text = String(messageText || '').trim().toLowerCase();
  if (!text) return false;

  if (cfg.matchMode === 'exact') {
    return keywords.some((kw) => text === kw);
  }
  return keywords.some((kw) => text.includes(kw));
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

async function deliverVerifiedGatedReward({
  automation,
  targetAccountId,
  accessToken,
  igScopedUserId,
  igUsername = null,
  existing = null,
  capturedEmail = null,
  deps = {},
}) {
  const upsertVerification = deps.upsertVerification || upsertVerificationRecord;
  const sendDm = deps.sendDm || sendInstagramDirectMessage;
  const claimCoupon = deps.claimCoupon || claimSingleUseCouponCode;

  const nowIso = new Date().toISOString();
  const expiresIso = existing?.expires_at || new Date(Date.now() + INTERACTION_TTL_MS).toISOString();
  const couponCodesConfigured = automation?.trigger_config?.followGate?.couponCodes;
  const shouldClaimCoupon =
    Array.isArray(couponCodesConfigured) ? couponCodesConfigured.length > 0 : Boolean(deps.claimCoupon);

  const claimedCode = shouldClaimCoupon
    ? await claimCoupon({
        automationId: automation.id,
        igScopedUserId,
        igUsername,
      }).catch(() => null)
    : null;

  await ensureAutomationPublicToken(automation).catch(() => null);

  const successMessage = buildGatedSuccessPayload({
    automation,
    couponCode: claimedCode,
  });

  const sendRes = await sendDm({
    igAccountId: targetAccountId,
    accessToken,
    recipient: { id: igScopedUserId },
    message: successMessage,
  });

  const resolvedEmail = capturedEmail || existing?.captured_email || null;
  const resolvedCode = claimedCode || existing?.claimed_coupon_code || null;

  await upsertVerification({
    automationId: automation.id,
    userId: automation.user_id,
    instagramAccountId: targetAccountId,
    igScopedUserId,
    igUsername,
    status: sendRes.sent ? 'completed' : 'error',
    retryCount: existing?.retry_count || 0,
    lastCheckedAt: nowIso,
    verifiedAt: existing?.verified_at || nowIso,
    deliveredAt: sendRes.sent ? nowIso : null,
    capturedEmail: resolvedEmail,
    claimedCouponCode: resolvedCode,
    lastErrorCode: sendRes.sent ? null : sendRes.code,
    lastErrorMessage: sendRes.sent ? null : sendRes.error,
    expiresAt: expiresIso,
  });

  if (sendRes.sent) {
    await safeRecordEvent(deps, {
      userId: automation.user_id,
      instagramAccountId: targetAccountId,
      igScopedUserId,
      igUsername,
      automationId: automation.id,
      direction: 'outbound',
      eventType: 'gated_reward',
      messageText: successMessage.text || successMessage.attachment?.payload?.text || 'Delivered gated link',
      metadata: { couponCode: resolvedCode, emailCaptured: Boolean(resolvedEmail) },
    });
  }

  await safeUpsertContact(deps, {
    userId: automation.user_id,
    instagramAccountId: targetAccountId,
    igScopedUserId,
    igUsername,
    email: resolvedEmail,
    couponCode: resolvedCode,
    addTags: buildAutoTags(
      automation,
      'converted-via-follow-gate',
      resolvedEmail ? 'lead-captured' : null,
      resolvedCode ? 'coupon-claimed' : null
    ),
    followGateStatus: 'converted_follower',
    automationId: automation.id,
    automationName: automation.name,
  });

  return {
    handled: true,
    action: 'send_gated_content',
    gatedContentSent: sendRes.sent,
    couponCode: resolvedCode,
    capturedEmail: resolvedEmail,
    error: sendRes.error || null,
  };
}

async function resolveVerifiedGatedFlow({
  automation,
  instagramAccountId,
  igScopedUserId,
  igUsername = null,
  interactionType = 'unlock_link',
  account = null,
  existing = null,
  deps = {},
}) {
  const upsertVerification = deps.upsertVerification || upsertVerificationRecord;
  const checkCapability = deps.checkCapability || checkFollowGateCapability;
  const getAccountToken = deps.getAccountToken || getConnectedInstagramAccountWithToken;
  const verifyFollower = deps.verifyFollower || verifyFollowerStatus;
  const sendDm = deps.sendDm || sendInstagramDirectMessage;

  const preventDuplicate = automation?.trigger_config?.followGate?.preventDuplicateDelivery !== false;
  if (preventDuplicate && existing?.status === 'completed' && existing?.delivered_at) {
    return { handled: true, action: 'already_delivered', gatedContentSent: false };
  }

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const isPostback = interactionType === 'unlock_link' || interactionType === 'im_following';
  if (isPostback && existing?.expires_at && new Date(existing.expires_at).getTime() < now) {
    await upsertVerification({
      automationId: automation.id,
      userId: automation.user_id,
      instagramAccountId,
      igScopedUserId,
      status: 'expired',
      retryCount: existing.retry_count || 0,
      lastCheckedAt: nowIso,
      lastErrorCode: 'INTERACTION_EXPIRED',
      lastErrorMessage: 'Follow verification window expired.',
      expiresAt: existing.expires_at,
    });
    await safeUpsertContact(deps, {
      userId: automation.user_id,
      instagramAccountId,
      igScopedUserId,
      igUsername,
      addTags: buildAutoTags(automation),
      followGateStatus: 'expired',
      automationId: automation.id,
      automationName: automation.name,
      incrementInteraction: false,
    });
    return { handled: true, action: 'expired', gatedContentSent: false };
  }

  const targetAccountId =
    instagramAccountId || automation.instagram_account_id || null;
  const capability = await checkCapability(automation.user_id, targetAccountId);
  if (!capability.supported) {
    return { handled: false, reason: capability.reason || 'UNSUPPORTED_CAPABILITY', error: capability.limitation };
  }

  const resolvedAccount =
    account || (await getAccountToken(automation.user_id, targetAccountId));
  if (!resolvedAccount?.access_token) {
    return { handled: false, reason: 'MISSING_ACCESS_TOKEN' };
  }

  const resolvedTargetAccountId = targetAccountId || resolvedAccount.instagram_user_id;
  const followerCheck = await verifyFollower({
    igsid: igScopedUserId,
    accessToken: resolvedAccount.access_token,
  });

  if (!followerCheck.verified) {
    if (interactionType === 'keyword_dm' && followerCheck.code === 'META_230') {
      const introMessage = buildInitialIntroPayload({ automation });
      const introRes = await sendDm({
        igAccountId: resolvedTargetAccountId,
        accessToken: resolvedAccount.access_token,
        recipient: { id: igScopedUserId },
        message: introMessage,
      });
      await upsertVerification({
        automationId: automation.id,
        userId: automation.user_id,
        instagramAccountId: targetAccountId,
        igScopedUserId,
        igUsername,
        status: introRes.sent ? 'pending' : 'error',
        retryCount: existing?.retry_count || 0,
        lastCheckedAt: nowIso,
        lastErrorCode: introRes.sent ? followerCheck.code : introRes.code,
        lastErrorMessage: introRes.sent ? followerCheck.error : introRes.error,
        expiresAt: existing?.expires_at || new Date(now + INTERACTION_TTL_MS).toISOString(),
      });
      return { handled: introRes.sent, action: 'send_initial_dm', gatedContentSent: false };
    }

    await upsertVerification({
      automationId: automation.id,
      userId: automation.user_id,
      instagramAccountId: targetAccountId,
      igScopedUserId,
      igUsername,
      status: 'error',
      retryCount: (existing?.retry_count || 0) + 1,
      lastCheckedAt: nowIso,
      lastErrorCode: followerCheck.code,
      lastErrorMessage: followerCheck.error,
      expiresAt: existing?.expires_at || new Date(now + INTERACTION_TTL_MS).toISOString(),
    });
    return { handled: true, action: 'verification_unavailable', gatedContentSent: false, error: followerCheck.error };
  }

  const resolvedUsername = followerCheck.username || igUsername || existing?.ig_username || null;

  if (followerCheck.isFollowing === true) {
    const captureEmail = Boolean(automation?.trigger_config?.followGate?.captureEmail);
    const hasEmail = Boolean(existing?.captured_email);

    if (captureEmail && !hasEmail) {
      const emailPrompt = buildEmailPromptPayload({ automation });
      const promptRes = await sendDm({
        igAccountId: targetAccountId,
        accessToken: resolvedAccount.access_token,
        recipient: { id: igScopedUserId },
        message: emailPrompt,
      });

      await upsertVerification({
        automationId: automation.id,
        userId: automation.user_id,
        instagramAccountId: targetAccountId,
        igScopedUserId,
        igUsername: resolvedUsername,
        status: promptRes.sent ? 'awaiting_email' : 'error',
        retryCount: existing?.retry_count || 0,
        lastCheckedAt: nowIso,
        verifiedAt: nowIso,
        lastErrorCode: promptRes.sent ? null : promptRes.code,
        lastErrorMessage: promptRes.sent ? null : promptRes.error,
        expiresAt: existing?.expires_at || new Date(now + INTERACTION_TTL_MS).toISOString(),
      });

      await safeRecordEvent(deps, {
        userId: automation.user_id,
        instagramAccountId: targetAccountId,
        igScopedUserId,
        igUsername: resolvedUsername,
        automationId: automation.id,
        direction: 'outbound',
        eventType: 'email_prompt',
        messageText: emailPrompt.text,
      });

      await safeUpsertContact(deps, {
        userId: automation.user_id,
        instagramAccountId: targetAccountId,
        igScopedUserId,
        igUsername: resolvedUsername,
        addTags: buildAutoTags(automation, 'converted-via-follow-gate', 'awaiting-email'),
        followGateStatus: 'awaiting_email',
        automationId: automation.id,
        automationName: automation.name,
      });

      return { handled: promptRes.sent, action: 'request_email', gatedContentSent: false, error: promptRes.error || null };
    }

    return deliverVerifiedGatedReward({
      automation,
      targetAccountId,
      accessToken: resolvedAccount.access_token,
      igScopedUserId,
      igUsername: resolvedUsername,
      existing: { ...existing, verified_at: nowIso },
      deps,
    });
  }

  const promptPayload = buildFollowPromptPayload({
    automation,
    accountUsername: resolvedAccount.username,
  });
  const promptRes = await sendDm({
    igAccountId: targetAccountId,
    accessToken: resolvedAccount.access_token,
    recipient: { id: igScopedUserId },
    message: promptPayload,
  });

  const nextRetryCount =
    interactionType === 'im_following'
      ? (existing?.retry_count || 0) + 1
      : existing?.retry_count || 0;

  await upsertVerification({
    automationId: automation.id,
    userId: automation.user_id,
    instagramAccountId: targetAccountId,
    igScopedUserId,
    igUsername: resolvedUsername,
    status: promptRes.sent ? 'pending' : 'error',
    retryCount: nextRetryCount,
    lastCheckedAt: nowIso,
    lastErrorCode: promptRes.sent ? null : promptRes.code,
    lastErrorMessage: promptRes.sent ? null : promptRes.error,
    expiresAt: existing?.expires_at || new Date(now + INTERACTION_TTL_MS).toISOString(),
  });

  await safeRecordEvent(deps, {
    userId: automation.user_id,
    instagramAccountId: targetAccountId,
    igScopedUserId,
    igUsername: resolvedUsername,
    automationId: automation.id,
    direction: 'outbound',
    eventType: 'follow_prompt',
    messageText: promptPayload.attachment?.payload?.text || 'Sent follow prompt',
  });

  await safeUpsertContact(deps, {
    userId: automation.user_id,
    instagramAccountId: targetAccountId,
    igScopedUserId,
    igUsername: resolvedUsername,
    addTags: buildAutoTags(automation, 'awaiting-follow-gate'),
    followGateStatus: 'pending_follow',
    automationId: automation.id,
    automationName: automation.name,
  });

  return {
    handled: promptRes.sent,
    action: 'send_follow_request',
    gatedContentSent: false,
    interactionType,
    error: promptRes.error || null,
  };
}

/**
 * Step 1: Comment-to-DM entry point.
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
  if (String(commenterId) === String(instagramAccountId)) {
    return { handled: false, reason: 'SELF_COMMENT_IGNORED' };
  }

  const findAutomations =
    deps.findAutomations ||
    ((accId) => findActiveAutomationsByTrigger(accId, 'comment_post'));
  const getAccountToken = deps.getAccountToken || getConnectedInstagramAccountWithToken;
  const getVerification = deps.getVerification || getVerificationRecord;
  const upsertVerification = deps.upsertVerification || upsertVerificationRecord;
  const sendDm = deps.sendDm || sendInstagramDirectMessage;
  const replyToComment = deps.replyToComment || replyToInstagramComment;

  const automations = await findAutomations(instagramAccountId);
  const matched = automations.find((auto) => doesCommentMatchAutomation(auto, commentData));
  if (!matched) {
    return { handled: false, reason: 'NO_MATCHING_AUTOMATION' };
  }

  const account = await getAccountToken(
    matched.user_id,
    matched.instagram_account_id || instagramAccountId
  );
  if (!account?.access_token) {
    return { handled: false, reason: 'MISSING_ACCESS_TOKEN' };
  }

  const commenterUsername = commentData?.from?.username || null;
  await safeRecordEvent(deps, {
    userId: matched.user_id,
    instagramAccountId,
    igScopedUserId: commenterId,
    igUsername: commenterUsername,
    automationId: matched.id,
    direction: 'inbound',
    eventType: 'comment',
    messageText: commentData?.text || 'Commented on post',
  });

  if (!matched?.trigger_config?.followGate?.enabled) {
    await ensureAutomationPublicToken(matched).catch(() => null);
    const commentReplyText = pickCommentReplyText(matched);
    const commentReplyRes = commentReplyText
      ? await replyToComment({
          commentId,
          accessToken: account.access_token,
          message: commentReplyText,
        }).catch(() => ({ replied: false }))
      : { replied: false };

    const standardPayload = buildStandardReplyPayload({ automation: matched });
    const replyRes = await sendDm({
      igAccountId: instagramAccountId,
      accessToken: account.access_token,
      recipient: { comment_id: commentId },
      message: standardPayload,
    });
    await safeUpsertContact(deps, {
      userId: matched.user_id,
      instagramAccountId,
      igScopedUserId: commenterId,
      igUsername: commenterUsername,
      addTags: buildAutoTags(matched),
      followGateStatus: 'interacted',
      automationId: matched.id,
      automationName: matched.name,
    });
    return {
      handled: replyRes.sent,
      action: 'send_standard_reply',
      gatedContentSent: false,
      commentReplySent: Boolean(commentReplyRes.replied),
      error: replyRes.error || null,
    };
  }

  const preventDuplicate = matched?.trigger_config?.followGate?.preventDuplicateDelivery !== false;
  const existing = await getVerification(matched.id, commenterId);
  if (preventDuplicate && existing?.status === 'completed' && existing?.delivered_at) {
    return { handled: true, action: 'already_delivered', gatedContentSent: false };
  }

  const commentReplyText = pickCommentReplyText(matched);
  const commentReplyRes = commentReplyText
    ? await replyToComment({
        commentId,
        accessToken: account.access_token,
        message: commentReplyText,
      }).catch(() => ({ replied: false }))
    : { replied: false };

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
    igUsername: commenterUsername,
    status: sendRes.sent ? 'pending' : 'error',
    retryCount: preventDuplicate ? existing?.retry_count || 0 : 0,
    lastCheckedAt: null,
    deliveredAt: preventDuplicate ? existing?.delivered_at || null : null,
    lastErrorCode: sendRes.sent ? null : sendRes.code,
    lastErrorMessage: sendRes.sent ? null : sendRes.error,
    expiresAt: expiresIso,
  });

  await safeUpsertContact(deps, {
    userId: matched.user_id,
    instagramAccountId,
    igScopedUserId: commenterId,
    igUsername: commenterUsername,
    addTags: buildAutoTags(matched, 'awaiting-follow-gate'),
    followGateStatus: 'pending_follow',
    automationId: matched.id,
    automationName: matched.name,
  });

  return {
    handled: sendRes.sent,
    action: 'send_initial_dm',
    gatedContentSent: false,
    commentReplySent: Boolean(commentReplyRes.replied),
    error: sendRes.error || null,
  };
}

/**
 * Handles incoming DM keyword automations, email capture replies, and button DM fallbacks.
 */
export async function processKeywordDmWebhook({
  instagramAccountId,
  messagingEvent,
  deps = {},
}) {
  const senderId = messagingEvent?.sender?.id;
  const msg = messagingEvent?.message;
  if (!instagramAccountId || !senderId || !msg || msg.is_echo || String(senderId) === String(instagramAccountId)) {
    return { handled: false, reason: 'IGNORED_DM_EVENT' };
  }

  const messageText = String(msg.text || '').trim();
  if (!messageText) {
    return { handled: false, reason: 'EMPTY_DM_TEXT' };
  }

  const findAutomations =
    deps.findAutomations ||
    ((accId) => findActiveAutomationsByTrigger(accId, 'keyword_dm'));
  const findPendingVerification =
    deps.findPendingVerification || findLatestPendingVerificationForUser;
  const getAutomation = deps.getAutomation || getAutomationByIdForWebhook;
  const getAccountToken = deps.getAccountToken || getConnectedInstagramAccountWithToken;
  const getVerification = deps.getVerification || getVerificationRecord;
  const sendDm = deps.sendDm || sendInstagramDirectMessage;

  const pending = await findPendingVerification(instagramAccountId, senderId);
  if (pending?.automation_id) {
    const pendingAutomation = await getAutomation(pending.automation_id);
    const fg = pendingAutomation?.trigger_config?.followGate;

    if (pendingAutomation?.status === 'active' && fg?.enabled) {
      if (pending.status === 'awaiting_email') {
        const account = await getAccountToken(
          pendingAutomation.user_id,
          pendingAutomation.instagram_account_id || instagramAccountId
        );
        if (!account?.access_token) {
          return { handled: false, reason: 'MISSING_ACCESS_TOKEN' };
        }
        const emailMatch = messageText.match(EMAIL_REGEX);
        if (emailMatch) {
          const capturedEmail = emailMatch[0].toLowerCase();
          await safeRecordEvent(deps, {
            userId: pendingAutomation.user_id,
            instagramAccountId,
            igScopedUserId: senderId,
            igUsername: pending.ig_username || null,
            automationId: pendingAutomation.id,
            direction: 'inbound',
            eventType: 'email_reply',
            messageText: capturedEmail,
          });
          return deliverVerifiedGatedReward({
            automation: pendingAutomation,
            targetAccountId: instagramAccountId,
            accessToken: account.access_token,
            igScopedUserId: senderId,
            igUsername: pending.ig_username || null,
            existing: pending,
            capturedEmail,
            deps,
          });
        }

        await sendDm({
          igAccountId: instagramAccountId,
          accessToken: account.access_token,
          recipient: { id: senderId },
          message: {
            text: 'Please reply with a valid email address (for example: name@example.com) so I can send your link.',
          },
        });
        return { handled: true, action: 'reprompt_email', gatedContentSent: false };
      }

      const unlockText = (String(fg.initialButtonLabel || '').trim() || 'Unlock Link').toLowerCase();
      const followText = (String(fg.imFollowingLabel || '').trim() || "I'm Following").toLowerCase();
      const lowerMsg = messageText.toLowerCase();
      if (lowerMsg === unlockText || lowerMsg === followText) {
        return resolveVerifiedGatedFlow({
          automation: pendingAutomation,
          instagramAccountId,
          igScopedUserId: senderId,
          interactionType: lowerMsg === followText ? 'im_following' : 'unlock_link',
          existing: pending,
          deps,
        });
      }
    }
  }

  const automations = await findAutomations(instagramAccountId);
  const matched = automations.find((auto) => doesDmMatchAutomation(auto, messageText));
  if (!matched) {
    return { handled: false, reason: 'NO_MATCHING_AUTOMATION' };
  }

  const account = await getAccountToken(
    matched.user_id,
    matched.instagram_account_id || instagramAccountId
  );
  if (!account?.access_token) {
    return { handled: false, reason: 'MISSING_ACCESS_TOKEN' };
  }

  await safeRecordEvent(deps, {
    userId: matched.user_id,
    instagramAccountId,
    igScopedUserId: senderId,
    automationId: matched.id,
    direction: 'inbound',
    eventType: 'keyword_dm',
    messageText,
  });

  if (!matched?.trigger_config?.followGate?.enabled) {
    await ensureAutomationPublicToken(matched).catch(() => null);
    const standardPayload = buildStandardReplyPayload({ automation: matched });
    const sendRes = await sendDm({
      igAccountId: instagramAccountId,
      accessToken: account.access_token,
      recipient: { id: senderId },
      message: standardPayload,
    });
    await safeUpsertContact(deps, {
      userId: matched.user_id,
      instagramAccountId,
      igScopedUserId: senderId,
      addTags: buildAutoTags(matched),
      followGateStatus: 'interacted',
      automationId: matched.id,
      automationName: matched.name,
    });
    return {
      handled: sendRes.sent,
      action: 'send_standard_reply',
      gatedContentSent: false,
      error: sendRes.error || null,
    };
  }

  const existing = await getVerification(matched.id, senderId);
  return resolveVerifiedGatedFlow({
    automation: matched,
    instagramAccountId,
    igScopedUserId: senderId,
    interactionType: 'keyword_dm',
    account,
    existing,
    deps,
  });
}

/**
 * Steps 2 & 3: Handles both "Unlock Link" and "I'm Following" postback clicks.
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

  const automation = await getAutomation(parsed.automationId);
  if (!automation || automation.status !== 'active' || !automation?.trigger_config?.followGate?.enabled) {
    return { handled: false, reason: 'AUTOMATION_INACTIVE_OR_MISSING' };
  }

  const existing = await getVerification(automation.id, senderId);
  return resolveVerifiedGatedFlow({
    automation,
    instagramAccountId,
    igScopedUserId: senderId,
    interactionType: parsed.interactionType,
    existing,
    deps,
  });
}

export const processImFollowingPostback = processFollowGatePostback;
