import crypto from 'node:crypto';
import config from '../config/env.js';
import {
  processCommentFollowGate,
  processFollowGatePostback,
} from '../services/automations/followGateWebhook.service.js';

/**
 * Verifies Meta X-Hub-Signature-256 HMAC signature against raw request body.
 */
export function verifyMetaWebhookSignature(rawBody, signatureHeader, appSecret = config.instagram.appSecret) {
  if (!rawBody || !signatureHeader || !appSecret) {
    return false;
  }
  const signature = String(signatureHeader);
  if (!signature.startsWith('sha256=')) {
    return false;
  }

  const expected = `sha256=${crypto
    .createHmac('sha256', appSecret)
    .update(rawBody)
    .digest('hex')}`;

  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (sigBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(sigBuf, expectedBuf);
}

/**
 * GET /api/webhooks/instagram
 * Handles Meta webhook subscription verification challenge.
 */
export const verifyInstagramWebhook = (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  const expectedToken = config.instagram.webhookVerifyToken;
  if (!expectedToken || mode !== 'subscribe' || token !== expectedToken) {
    return res.status(403).json({
      success: false,
      error: 'Webhook verification failed.',
    });
  }

  return res.status(200).send(String(challenge || ''));
};

/**
 * POST /api/webhooks/instagram
 * Verifies Meta webhook signature and dispatches Follow-to-Continue
 * comment triggers and "I'm Following" postback interactions.
 */
export const receiveInstagramWebhook = async (req, res) => {
  const signature = req.get('x-hub-signature-256');
  if (!verifyMetaWebhookSignature(req.rawBody, signature)) {
    return res.status(401).json({
      success: false,
      error: 'Invalid webhook signature.',
    });
  }

  const body = req.body || {};
  if (body.object !== 'instagram' || !Array.isArray(body.entry)) {
    return res.status(200).json({ received: true, processed: 0 });
  }

  const tasks = [];

  for (const entry of body.entry) {
    const instagramAccountId = entry?.id;

    if (Array.isArray(entry?.changes)) {
      for (const change of entry.changes) {
        if (change?.field === 'comments' && change?.value) {
          tasks.push(
            processCommentFollowGate({
              instagramAccountId,
              commentData: change.value,
            }).catch((err) => {
              console.error('[Webhook] Follow-gate comment processing error:', err.message);
              return { handled: false, error: err.message };
            })
          );
        }
      }
    }

    if (Array.isArray(entry?.messaging)) {
      for (const messagingEvent of entry.messaging) {
        if (messagingEvent?.postback?.payload) {
          tasks.push(
            processFollowGatePostback({
              instagramAccountId,
              messagingEvent,
            }).catch((err) => {
              console.error('[Webhook] Follow-gate postback processing error:', err.message);
              return { handled: false, error: err.message };
            })
          );
        }
      }
    }
  }

  const results = await Promise.all(tasks);
  return res.status(200).json({
    received: true,
    processed: results.length,
  });
};
