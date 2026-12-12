import crypto from 'crypto';
import {
  listAutomationsByUser,
  getAutomationById,
  createAutomationRecord,
  updateAutomationRecord,
  deleteAutomationRecord,
} from '../services/supabase/automationsDb.service.js';
import {
  checkFollowGateCapability,
  ensureInstagramWebhookSubscription,
} from '../services/automations/followGate.service.js';

const VALID_TRIGGERS = new Set(['keyword_dm', 'comment_post', 'story_reply']);
const VALID_STATUSES = new Set(['draft', 'active', 'paused']);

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
    lastActivityAt: row.last_activity_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const validatePayload = (body) => {
  const {
    name,
    triggerType,
    triggerConfig,
    followGate,
    replyMessage,
    buttonLabel,
    buttonUrl,
    status,
  } = body || {};

  if (!name || typeof name !== 'string' || !name.trim()) {
    return 'Automation name is required.';
  }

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

  if (effectiveStatus === 'active' && triggerType === 'comment_post') {
    if (triggerConfig?.postScope === 'specific' && !String(triggerConfig?.postReference || '').trim()) {
      return 'Please select or enter a target Instagram post for this comment automation.';
    }
  }

  if (gate.enabled) {
    if (effectiveStatus === 'active') {
      if (!gate.initialMessage) {
        return 'Initial DM message is required when Follow to Continue is enabled.';
      }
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
    if ((gate.gatedButtonLabel && !gate.gatedButtonUrl) || (!gate.gatedButtonLabel && gate.gatedButtonUrl)) {
      return 'Both link label and URL are required for the optional post-follow link.';
    }
  } else if (effectiveStatus === 'active') {
    if (!replyMessage || typeof replyMessage !== 'string' || !replyMessage.trim()) {
      return 'Reply message text is required before activating an automation.';
    }
  }

  if (!gate.enabled) {
    const trimmedLabel = typeof buttonLabel === 'string' ? buttonLabel.trim() : '';
    const trimmedUrl = typeof buttonUrl === 'string' ? buttonUrl.trim() : '';

    if (trimmedUrl && !/^https?:\/\/.+/i.test(trimmedUrl)) {
      return 'Button URL must start with http:// or https://.';
    }
    if ((trimmedLabel && !trimmedUrl) || (!trimmedLabel && trimmedUrl)) {
      return 'Both button label and URL are required when adding an optional link button.';
    }
  }

  return null;
};

export const getFollowGateCapability = async (req, res) => {
  try {
    const capability = await checkFollowGateCapability(req.userId);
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
    return res.json({ success: true, automation: mapAutomationRow(row) });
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
      instagramUsername = '',
      triggerType,
      triggerConfig = {},
      followGate,
      replyMessage = '',
      buttonLabel = '',
      buttonUrl = '',
      status = 'draft',
    } = req.body;

    const normalizedGate = normalizeFollowGate(followGate ?? triggerConfig?.followGate);
    if (normalizedGate.enabled && status === 'active') {
      const capability = await checkFollowGateCapability(req.userId);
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
      instagram_account_id: String(instagramAccountId || ''),
      instagram_username: String(instagramUsername || ''),
      name: name.trim(),
      trigger_type: triggerType,
      trigger_config: baseConfig,
      reply_message: String(replyMessage || '').trim(),
      button_label: String(buttonLabel || '').trim() || null,
      button_url: String(buttonUrl || '').trim() || null,
      status: VALID_STATUSES.has(status) ? status : 'draft',
      last_activity_at: now,
      created_at: now,
      updated_at: now,
    };

    const created = await createAutomationRecord(record);
    if (record.status === 'active') {
      await ensureInstagramWebhookSubscription({
        userId: req.userId,
        igAccountId: record.instagram_account_id,
      });
    }
    return res.status(201).json({ success: true, automation: mapAutomationRow(created) });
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

    if (normalizedGate.enabled && merged.status === 'active') {
      const capability = await checkFollowGateCapability(req.userId);
      if (!capability.supported) {
        return res.status(422).json({ success: false, error: capability.limitation });
      }
    }

    const updates = {
      name: merged.name.trim(),
      trigger_type: merged.triggerType,
      trigger_config: mergedConfig,
      reply_message: String(merged.replyMessage || '').trim(),
      button_label: String(merged.buttonLabel || '').trim() || null,
      button_url: String(merged.buttonUrl || '').trim() || null,
      status: merged.status,
      last_activity_at: new Date().toISOString(),
    };

    if (req.body?.instagramAccountId !== undefined) {
      updates.instagram_account_id = String(req.body.instagramAccountId || '');
    }
    if (req.body?.instagramUsername !== undefined) {
      updates.instagram_username = String(req.body.instagramUsername || '');
    }

    const updated = await updateAutomationRecord(req.params.id, req.userId, updates);
    if (merged.status === 'active') {
      await ensureInstagramWebhookSubscription({
        userId: req.userId,
        igAccountId: updated?.instagram_account_id || existing?.instagram_account_id,
      });
    }
    return res.json({ success: true, automation: mapAutomationRow(updated) });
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
