import { config } from '../config/env.js';
import {
  getConnectedInstagramAccounts,
  getConnectedInstagramAccountWithToken,
  getOwnedInstagramAccountRecord,
} from '../services/supabase/db.service.js';
import {
  listAudienceContacts,
  updateContactTags,
  listDmEventsForUser,
  recordDmConversationEvent,
  upsertAudienceContact,
} from '../services/supabase/crmDb.service.js';
import { sendInstagramDirectMessage } from '../services/automations/followGate.service.js';

function mapContactRow(row) {
  return {
    id: row.id,
    instagramAccountId: row.instagram_account_id,
    igScopedUserId: row.ig_scoped_user_id,
    igUsername: row.ig_username || '',
    fullName: row.full_name || '',
    email: row.email || '',
    tags: Array.isArray(row.tags) ? row.tags : [],
    followGateStatus: row.follow_gate_status || 'interacted',
    lastAutomationId: row.last_automation_id || null,
    lastAutomationName: row.last_automation_name || '',
    lastCouponCode: row.last_coupon_code || '',
    interactionsCount: row.interactions_count || 1,
    lastInteractionAt: row.last_interaction_at,
  };
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export const getContacts = async (req, res) => {
  try {
    const funnel = String(req.query.funnel || 'all');
    const tag = String(req.query.tag || '');
    const search = String(req.query.search || '');
    const rawAccountId = String(req.query.instagramAccountId || '').trim();

    let resolvedInstagramUserId = '';
    if (rawAccountId && rawAccountId !== 'all') {
      const owned = await getOwnedInstagramAccountRecord(req.userId, rawAccountId);
      if (!owned) {
        return res.status(400).json({ success: false, error: 'Selected Instagram account was not found.' });
      }
      resolvedInstagramUserId = owned.instagram_user_id;
    }

    const allContacts = await listAudienceContacts({
      userId: req.userId,
      instagramAccountId: resolvedInstagramUserId,
    });
    const filtered =
      funnel === 'all' && !tag && !search
        ? allContacts
        : await listAudienceContacts({
            userId: req.userId,
            instagramAccountId: resolvedInstagramUserId,
            funnel,
            tag,
            search,
          });

    const allTagsSet = new Set();
    for (const row of allContacts) {
      for (const t of Array.isArray(row.tags) ? row.tags : []) {
        allTagsSet.add(t);
      }
    }

    const stats = {
      total: allContacts.length,
      convertedFollowers: allContacts.filter((c) => c.follow_gate_status === 'converted_follower').length,
      pendingFollow: allContacts.filter(
        (c) => c.follow_gate_status === 'pending_follow' || c.follow_gate_status === 'awaiting_email'
      ).length,
      emailsCaptured: allContacts.filter((c) => Boolean(c.email)).length,
    };

    return res.json({
      success: true,
      contacts: filtered.map(mapContactRow),
      stats,
      availableTags: Array.from(allTagsSet).sort(),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

export const patchContactTags = async (req, res) => {
  try {
    const tags = Array.isArray(req.body?.tags) ? req.body.tags : [];
    const updated = await updateContactTags(req.params.id, req.userId, tags);
    return res.json({ success: true, contact: mapContactRow(updated) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

export const exportContactsCsv = async (req, res) => {
  try {
    const funnel = String(req.query.funnel || 'all');
    const tag = String(req.query.tag || '');
    const search = String(req.query.search || '');
    const rawAccountId = String(req.query.instagramAccountId || '').trim();

    let resolvedInstagramUserId = '';
    if (rawAccountId && rawAccountId !== 'all') {
      const owned = await getOwnedInstagramAccountRecord(req.userId, rawAccountId);
      if (!owned) {
        return res.status(400).json({ success: false, error: 'Selected Instagram account was not found.' });
      }
      resolvedInstagramUserId = owned.instagram_user_id;
    }

    const rows = await listAudienceContacts({
      userId: req.userId,
      instagramAccountId: resolvedInstagramUserId,
      funnel,
      tag,
      search,
    });

    const header = [
      'Username',
      'IG_Scoped_ID',
      'Email',
      'Funnel_Status',
      'Tags',
      'Discount_Code',
      'Last_Automation',
      'Interactions',
      'Last_Interaction_At',
    ].join(',');

    const lines = rows.map((r) =>
      [
        r.ig_username || '',
        r.ig_scoped_user_id || '',
        r.email || '',
        r.follow_gate_status || '',
        (Array.isArray(r.tags) ? r.tags : []).join(';'),
        r.last_coupon_code || '',
        r.last_automation_name || '',
        r.interactions_count || 1,
        r.last_interaction_at || '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="clipandpost-contacts.csv"');
    return res.status(200).send([header, ...lines].join('\r\n'));
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

export const getConversations = async (req, res) => {
  try {
    const requestedAccountId = String(req.query.instagramAccountId || '').trim() || null;
    const [account, connectedAccounts] = await Promise.all([
      getConnectedInstagramAccountWithToken(req.userId, requestedAccountId),
      getConnectedInstagramAccounts(req.userId),
    ]);

    if (requestedAccountId && !account) {
      return res.status(400).json({
        success: false,
        error: 'Selected Instagram account is not connected to your ClipAndPost account.',
      });
    }

    const contacts = account?.instagram_user_id
      ? await listAudienceContacts({
          userId: req.userId,
          instagramAccountId: account.instagram_user_id,
        })
      : [];

    const contactByIgsid = new Map(contacts.map((c) => [String(c.ig_scoped_user_id), mapContactRow(c)]));
    const threads = [];
    let metaWarning = null;

    if (account?.instagram_user_id && account?.access_token) {
      try {
        const version = config.instagram.graphApiVersion || 'v21.0';
        const host = config.instagram.configId ? 'https://graph.facebook.com' : 'https://graph.instagram.com';
        const url = new URL(`${host}/${version}/${encodeURIComponent(account.instagram_user_id)}/conversations`);
        url.searchParams.set('platform', 'instagram');
        url.searchParams.set('fields', 'id,updated_time,participants');
        url.searchParams.set('limit', '30');
        url.searchParams.set('access_token', account.access_token);

        const r = await fetch(url.toString());
        const data = await r.json().catch(() => ({}));

        if (r.ok && Array.isArray(data.data)) {
          const seenParticipants = new Set();
          for (const conv of data.data) {
            const participants = conv?.participants?.data || [];
            const other =
              participants.find((p) => String(p.id) !== String(account.instagram_user_id)) ||
              participants[0];
            if (!other?.id) continue;
            seenParticipants.add(String(other.id));
            const contact = contactByIgsid.get(String(other.id)) || null;
            threads.push({
              conversationId: conv.id,
              igScopedUserId: String(other.id),
              igUsername: other.username || contact?.igUsername || 'instagram_user',
              updatedAt: conv.updated_time || contact?.lastInteractionAt || null,
              contact,
              source: 'meta',
            });
          }

          for (const c of contacts) {
            const igsid = String(c.ig_scoped_user_id);
            if (!seenParticipants.has(igsid)) {
              threads.push({
                conversationId: `local:${igsid}`,
                igScopedUserId: igsid,
                igUsername: c.igUsername || 'instagram_user',
                updatedAt: c.lastInteractionAt,
                contact: mapContactRow(c),
                source: 'crm',
              });
            }
          }
        } else {
          metaWarning = data?.error?.message || `Meta conversations check returned HTTP ${r.status}.`;
        }
      } catch (metaErr) {
        metaWarning = metaErr.message;
      }
    }

    if (threads.length === 0 && contacts.length > 0) {
      for (const c of contacts) {
        threads.push({
          conversationId: `local:${c.ig_scoped_user_id}`,
          igScopedUserId: String(c.ig_scoped_user_id),
          igUsername: c.igUsername || 'instagram_user',
          updatedAt: c.lastInteractionAt,
          contact: mapContactRow(c),
          source: 'crm',
        });
      }
    }

    return res.json({
      success: true,
      account: account
        ? {
            id: account.id,
            instagramUserId: account.instagram_user_id,
            username: account.username,
            profilePictureUrl: account.profile_picture_url || '',
          }
        : null,
      accounts: connectedAccounts,
      threads,
      metaWarning,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

export const getConversationMessages = async (req, res) => {
  try {
    const conversationId = String(req.params.conversationId || '');
    const igScopedUserId = String(req.query.igScopedUserId || '');
    const requestedAccountId = String(req.query.instagramAccountId || '').trim() || null;

    const account = await getConnectedInstagramAccountWithToken(req.userId, requestedAccountId);
    if (requestedAccountId && !account) {
      return res.status(400).json({
        success: false,
        error: 'Selected Instagram account is not connected to your ClipAndPost account.',
      });
    }

    const igAccountFilter = account?.instagram_user_id || '';
    const [contacts, events] = await Promise.all([
      listAudienceContacts({ userId: req.userId, instagramAccountId: igAccountFilter }),
      igScopedUserId
        ? listDmEventsForUser(req.userId, igScopedUserId, igAccountFilter)
        : Promise.resolve([]),
    ]);

    const contact = contacts.find((c) => String(c.ig_scoped_user_id) === igScopedUserId);
    let metaMessages = [];
    let metaWarning = null;

    if (
      conversationId &&
      !conversationId.startsWith('local:') &&
      account?.access_token
    ) {
      try {
        const version = config.instagram.graphApiVersion || 'v21.0';
        const host = config.instagram.configId ? 'https://graph.facebook.com' : 'https://graph.instagram.com';
        const url = new URL(`${host}/${version}/${encodeURIComponent(conversationId)}/messages`);
        url.searchParams.set('fields', 'id,created_time,from,to,message,attachments');
        url.searchParams.set('limit', '50');
        url.searchParams.set('access_token', account.access_token);

        const r = await fetch(url.toString());
        const data = await r.json().catch(() => ({}));
        if (r.ok && Array.isArray(data.data)) {
          metaMessages = data.data
            .map((m) => ({
              id: m.id,
              createdAt: m.created_time,
              fromId: m.from?.id || '',
              fromUsername: m.from?.username || '',
              isSelf: account?.instagram_user_id
                ? String(m.from?.id) === String(account.instagram_user_id)
                : false,
              text:
                m.message ||
                m.attachments?.data?.[0]?.generic_template?.title ||
                '[Interactive DM Attachment]',
              buttons:
                m.attachments?.data?.[0]?.generic_template?.cta?.map((c) => c.title) || [],
            }))
            .reverse();
        } else {
          metaWarning = data?.error?.message || `Unable to fetch Meta messages (HTTP ${r.status}).`;
        }
      } catch (err) {
        metaWarning = err.message;
      }
    }

    return res.json({
      success: true,
      messages: metaMessages,
      automationEvents: events.map((e) => ({
        id: e.id,
        direction: e.direction,
        eventType: e.event_type,
        text: e.message_text,
        metadata: e.metadata || {},
        createdAt: e.created_at,
      })),
      contact: contact ? mapContactRow(contact) : null,
      metaWarning,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

export const sendConversationReply = async (req, res) => {
  try {
    const igScopedUserId = String(req.body?.igScopedUserId || '').trim();
    const messageText = String(req.body?.messageText || '').trim();
    const igUsername = String(req.body?.igUsername || '').trim() || null;
    const requestedAccountId = String(req.body?.instagramAccountId || '').trim() || null;

    if (!igScopedUserId || !messageText) {
      return res.status(400).json({
        success: false,
        error: 'Recipient IGSID and message text are required.',
      });
    }

    const account = await getConnectedInstagramAccountWithToken(req.userId, requestedAccountId);
    if (!account?.instagram_user_id || !account?.access_token) {
      return res.status(400).json({
        success: false,
        error: 'Connected Instagram account with Messaging permissions is required.',
      });
    }

    const sendRes = await sendInstagramDirectMessage({
      igAccountId: account.instagram_user_id,
      accessToken: account.access_token,
      recipient: { id: igScopedUserId },
      message: { text: messageText },
    });

    if (!sendRes.sent) {
      return res.status(422).json({
        success: false,
        error: sendRes.error || 'Failed to send Instagram DM.',
      });
    }

    await recordDmConversationEvent({
      userId: req.userId,
      instagramAccountId: account.instagram_user_id,
      igScopedUserId,
      igUsername,
      direction: 'outbound',
      eventType: 'manual_reply',
      messageText,
    });

    await upsertAudienceContact({
      userId: req.userId,
      instagramAccountId: account.instagram_user_id,
      igScopedUserId,
      igUsername,
      incrementInteraction: false,
    }).catch(() => null);

    return res.json({ success: true, messageId: sendRes.messageId });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};
