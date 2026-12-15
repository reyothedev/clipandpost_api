import crypto from 'crypto';
import {
  listAutomationsByUser,
  getAutomationById,
  createAutomationRecord,
  updateAutomationRecord,
  deleteAutomationRecord,
} from '../services/supabase/automationsDb.service.js';
import {
  generatePublicToken,
  isValidPublicToken,
} from '../services/supabase/linkInBioDb.service.js';
import {
  checkFollowGateCapability,
  ensureInstagramWebhookSubscription,
} from '../services/automations/followGate.service.js';
import {
  syncAutomationCouponCodes,
  getCouponPoolSummary,
} from '../services/supabase/crmDb.service.js';
import { getOwnedInstagramAccountRecord } from '../services/supabase/db.service.js';

const VALID_TRIGGERS = new Set(['keyword_dm', 'comment_post', 'story_reply']);
const VALID_STATUSES = new Set(['draft', 'active', 'paused']);

const normalizeStringList = (val, { lowercase = false } = {}) => {
  const items = Array.isArray(val)
    ? val
    : typeof val === 'string'
    ? val.split(/[\n,]+/)
    : [];
  const cleaned = items
    .map((item) => {
      const s = String(item || '').trim();
      return lowercase ? s.toLowerCase().replace(/\s+/g, '-') : s;
    })
    .filter(Boolean);
  return Array.from(new Set(cleaned));
};

const normalizeFollowGate = (raw) => {
  const fg = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: Boolean(fg.enabled),
    initialMessage: String(fg.initialMessage || '').trim(),
    initialButtonLabel: String(fg.initialButtonLabel || '').trim() || 'Unlock Link',
    followRequestMessage: String(fg.followRequestMessage || '').trim(),
    visitProfileLabel: String(fg.visitProfileLabel || '').trim() || 'Visit Profile',
    imFollowingLabel: String(fg.imFollowingLabel || '').trim() || "I'm Following",
    postFollowMessage: String(fg.postFollowMessage || '').trim(),
    gatedContent: String(fg.gatedContent || '').trim(),
    gatedButtonLabel: String(fg.gatedButtonLabel || '').trim(),
    gatedButtonUrl: String(fg.gatedButtonUrl || '').trim(),
    preventDuplicateDelivery: fg.preventDuplicateDelivery !== false,
    autoTags: normalizeStringList(fg.autoTags, { lowercase: true }),
    captureEmail: Boolean(fg.captureEmail),
    emailPromptMessage: String(fg.emailPromptMessage || '').trim(),
    couponCodes: normalizeStringList(fg.couponCodes),
  };
};

const mapAutomationRow = (row) => {
  if (!row) return null;
  const triggerConfig = row.trigger_config || {};
  const followGate = normalizeFollowGate(triggerConfig.followGate);

  return {
    id: row.id,
    userId: row.user_id,
    instagramAccountId: row.instagram_account_id || '',
    instagramUsername: row.instagram_username || '',
    name: row.name,
    triggerType: row.trigger_type,
    triggerConfig,
    followGate,
    replyMessage: row.reply_message || '',
    buttonLabel: row.button_label || '',
    buttonUrl: row.button_url || '',
    status: row.status,
    conversationsCount: row.conversations_count || 0,
    repliesCount: row.replies_count || 0,
    analytics: {
      promotionalVisits: Number(row.redirect_analytics?.promotionalVisits || 0),
      accessClicks: Number(row.redirect_analytics?.accessClicks || 0),
      hasEvents: Boolean(row.redirect_analytics?.hasEvents),
    },
    lastActivityAt: row.last_activity_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const deriveAutomationName = ({ triggerType, triggerConfig }) => {
  const keywords = Array.isArray(triggerConfig?.keywords)
    ? triggerConfig.keywords.map((k) => String(k || '').trim()).filter(Boolean)
    : [];
  const kwSuffix = keywords.length > 0 ? `: ${keywords.slice(0, 2).join(', ')}` : '';
  if (triggerType === 'comment_post') {
    if (kwSuffix) return `Comment${kwSuffix}`;
    return triggerConfig?.postScope === 'specific'
      ? 'Comment on Specific Post'
      : 'Comment on a Post';
  }
  if (triggerType === 'story_reply') {
    return kwSuffix ? `Story Reply${kwSuffix}` : 'Story Reply';
  }
  return kwSuffix ? `Keyword DM${kwSuffix}` : 'Keyword in DM';
};

const validatePayload = (body) => {
  const {
    triggerType,
    triggerConfig,
    followGate,
    replyMessage,
    buttonLabel,
    buttonUrl,
    status,
  } = body || {};

  if (!VALID_TRIGGERS.has(triggerType)) {
    return 'Select a valid trigger type (keyword_dm, comment_post, or story_reply).';
  }

  if (status !== undefined && !VALID_STATUSES.has(status)) {
    return 'Invalid automation status.';
  }

  const effectiveStatus = status || 'draft';
  const gate = normalizeFollowGate(followGate ?? triggerConfig?.followGate);

  if (effectiveStatus === 'active' && triggerType === 'keyword_dm') {
    const keywords = Array.isArray(triggerConfig?.keywords)
      ? triggerConfig.keywords.filter((k) => String(k).trim())
      : [];
    if (keywords.length === 0) {
      return 'Please enter at least one trigger keyword before activating.';
    }
  }

  if (triggerType === 'comment_post') {
    const commentReplies = Array.isArray(triggerConfig?.commentReplies)
      ? triggerConfig.commentReplies.map((r) => String(r || '').trim()).filter(Boolean)
      : [];
    if (commentReplies.length > 5) {
      return 'You can configure up to 5 comment replies.';
    }
    if (effectiveStatus === 'active') {
      if (triggerConfig?.postScope === 'specific' && !String(triggerConfig?.postReference || '').trim()) {
        return 'Please select or enter a target Instagram post for this comment automation.';
      }
      if (commentReplies.length < 3) {
        return 'At least 3 comment replies are required before activating a comment automation.';
      }
    }
  }

  if (effectiveStatus === 'active') {
    if (!replyMessage || typeof replyMessage !== 'string' || !replyMessage.trim()) {
      return 'DM message text is required before activating an automation.';
    }
  }

  if (gate.enabled) {
    if (effectiveStatus === 'active') {
      if (!gate.followRequestMessage) {
        return 'Follow request message is required when Follow to Continue is enabled.';
      }
      if (!gate.postFollowMessage) {
        return 'Post-follow success message is required when Follow to Continue is enabled.';
      }
    }
    if (gate.gatedButtonUrl && !/^https?:\/\/.+/i.test(gate.gatedButtonUrl)) {
      return 'Post-follow link URL must start with http:// or https://.';
    }
  }

  const trimmedLabel = typeof buttonLabel === 'string' ? buttonLabel.trim() : '';
  const trimmedUrl = typeof buttonUrl === 'string' ? buttonUrl.trim() : '';

  if (trimmedUrl && !/^https?:\/\/.+/i.test(trimmedUrl)) {
    return 'Link URL must start with http:// or https://.';
  }
  if (trimmedUrl && !trimmedLabel) {
    return 'Button label is required when a Link URL is entered.';
  }

  return null;
};

export const getFollowGateCapability = async (req, res) => {
  try {
    const instagramAccountId = req.query?.instagramAccountId
      ? String(req.query.instagramAccountId).trim()
      : null;
    const capability = await checkFollowGateCapability(req.userId, instagramAccountId);
    return res.json({ success: true, capability });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

export const listAutomations = async (req, res) => {
  try {
    const rows = await listAutomationsByUser(req.userId);
    return res.json({ success: true, automations: rows.map(mapAutomationRow) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

export const getAutomation = async (req, res) => {
  try {
    const row = await getAutomationById(req.params.id, req.userId);
    if (!row) {
      return res.status(404).json({ success: false, error: 'Automation not found.' });
    }
    const couponSummary = await getCouponPoolSummary(row.id).catch(() => null);
    return res.json({ success: true, automation: { ...mapAutomationRow(row), couponSummary } });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

export const createAutomation = async (req, res) => {
  try {
    const validationErr = validatePayload(req.body);
    if (validationErr) {
      return res.status(400).json({ success: false, error: validationErr });
    }

    const {
      name,
      instagramAccountId = '',
      triggerType,
      triggerConfig = {},
      followGate,
      replyMessage = '',
      buttonLabel = '',
      buttonUrl = '',
      status = 'draft',
    } = req.body;

    const ownedAccount = await getOwnedInstagramAccountRecord(
      req.userId,
      instagramAccountId || null
    );
    if (instagramAccountId && !ownedAccount) {
      return res.status(400).json({
        success: false,
        error: 'Selected Instagram account is not connected to your ClipAndPost account.',
      });
    }
    const verifiedAccountId = ownedAccount?.instagram_user_id || '';
    const verifiedUsername = ownedAccount?.username || '';

    const normalizedGate = normalizeFollowGate(followGate ?? triggerConfig?.followGate);
    const trimmedName = typeof name === 'string' && name.trim()
      ? name.trim()
      : deriveAutomationName({ triggerType, triggerConfig });
    if (normalizedGate.enabled && status === 'active') {
      const capability = await checkFollowGateCapability(req.userId, verifiedAccountId || null);
      if (!capability.supported) {
        return res.status(422).json({ success: false, error: capability.limitation });
      }
    }

    const baseConfig = triggerConfig && typeof triggerConfig === 'object' ? { ...triggerConfig } : {};
    baseConfig.followGate = normalizedGate;

    const now = new Date().toISOString();
    const record = {
      id: `auto_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      user_id: req.userId,
      instagram_account_id: verifiedAccountId,
      instagram_username: verifiedUsername,
      name: trimmedName,
      trigger_type: triggerType,
      trigger_config: baseConfig,
      reply_message: String(replyMessage || '').trim(),
      button_label: String(buttonLabel || '').trim() || null,
      button_url: String(buttonUrl || '').trim() || null,
      public_token: generatePublicToken(),
      status: VALID_STATUSES.has(status) ? status : 'draft',
      last_activity_at: now,
      created_at: now,
      updated_at: now,
    };

    const created = await createAutomationRecord(record);
    const couponSummary = await syncAutomationCouponCodes({
      automationId: created.id,
      userId: req.userId,
      codes: normalizedGate.couponCodes,
    }).catch((err) => {
      console.warn('[Automations] Coupon sync skipped:', err.message);
      return null;
    });
    if (record.status === 'active') {
      await ensureInstagramWebhookSubscription({
        userId: req.userId,
        igAccountId: record.instagram_account_id,
      });
    }
    return res.status(201).json({ success: true, automation: { ...mapAutomationRow(created), couponSummary } });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

export const updateAutomation = async (req, res) => {
  try {
    const existing = await getAutomationById(req.params.id, req.userId);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Automation not found.' });
    }

    const existingConfig = existing.trigger_config || {};
    const mergedConfig = req.body?.triggerConfig
      ? { ...req.body.triggerConfig }
      : { ...existingConfig };
    const normalizedGate = normalizeFollowGate(
      req.body?.followGate ?? mergedConfig.followGate ?? existingConfig.followGate
    );
    mergedConfig.followGate = normalizedGate;

    const merged = {
      name: req.body?.name ?? existing.name,
      triggerType: req.body?.triggerType ?? existing.trigger_type,
      triggerConfig: mergedConfig,
      followGate: normalizedGate,
      replyMessage: req.body?.replyMessage ?? existing.reply_message,
      buttonLabel: req.body?.buttonLabel ?? existing.button_label ?? '',
      buttonUrl: req.body?.buttonUrl ?? existing.button_url ?? '',
      status: req.body?.status ?? existing.status,
    };

    const validationErr = validatePayload(merged);
    if (validationErr) {
      return res.status(400).json({ success: false, error: validationErr });
    }

    let targetAccountId = existing.instagram_account_id || '';
    let targetUsername = existing.instagram_username || '';
    if (req.body?.instagramAccountId !== undefined) {
      const requestedId = String(req.body.instagramAccountId || '').trim();
      if (!requestedId) {
        targetAccountId = '';
        targetUsername = '';
      } else {
        const ownedAccount = await getOwnedInstagramAccountRecord(req.userId, requestedId);
        if (!ownedAccount) {
          return res.status(400).json({
            success: false,
            error: 'Selected Instagram account is not connected to your ClipAndPost account.',
          });
        }
        targetAccountId = ownedAccount.instagram_user_id;
        targetUsername = ownedAccount.username;
      }
    }

    if (normalizedGate.enabled && merged.status === 'active') {
      const capability = await checkFollowGateCapability(req.userId, targetAccountId || null);
      if (!capability.supported) {
        return res.status(422).json({ success: false, error: capability.limitation });
      }
    }

    const updates = {
      name:
        (typeof merged.name === 'string' && merged.name.trim()) ||
        deriveAutomationName({ triggerType: merged.triggerType, triggerConfig: mergedConfig }),
      trigger_type: merged.triggerType,
      trigger_config: mergedConfig,
      reply_message: String(merged.replyMessage || '').trim(),
      button_label: String(merged.buttonLabel || '').trim() || null,
      button_url: String(merged.buttonUrl || '').trim() || null,
      public_token: isValidPublicToken(existing.public_token)
        ? existing.public_token
        : generatePublicToken(),
      status: merged.status,
      last_activity_at: new Date().toISOString(),
    };

    if (req.body?.instagramAccountId !== undefined) {
      updates.instagram_account_id = targetAccountId;
      updates.instagram_username = targetUsername;
    }

    const updated = await updateAutomationRecord(req.params.id, req.userId, updates);
    const couponSummary = await syncAutomationCouponCodes({
      automationId: updated.id,
      userId: req.userId,
      codes: normalizedGate.couponCodes,
    }).catch((err) => {
      console.warn('[Automations] Coupon sync skipped:', err.message);
      return null;
    });
    if (merged.status === 'active') {
      await ensureInstagramWebhookSubscription({
        userId: req.userId,
        igAccountId: updated?.instagram_account_id || existing?.instagram_account_id,
      });
    }
    return res.json({ success: true, automation: { ...mapAutomationRow(updated), couponSummary } });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

export const deleteAutomation = async (req, res) => {
  try {
    const existing = await getAutomationById(req.params.id, req.userId);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Automation not found.' });
    }
    await deleteAutomationRecord(req.params.id, req.userId);
    return res.json({ success: true, deletedId: req.params.id });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};
