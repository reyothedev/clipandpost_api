import { Router } from 'express';
import { resolveAuthenticatedUser } from '../middleware/auth.middleware.js';
import {
  getContacts,
  patchContactTags,
  exportContactsCsv,
  getConversations,
  getConversationMessages,
  sendConversationReply,
} from '../controllers/engagement.controller.js';

const router = Router();

router.get('/contacts', resolveAuthenticatedUser, getContacts);
router.get('/contacts/export', resolveAuthenticatedUser, exportContactsCsv);
router.patch('/contacts/:id/tags', resolveAuthenticatedUser, patchContactTags);

router.get('/conversations', resolveAuthenticatedUser, getConversations);
router.get('/conversations/:conversationId/messages', resolveAuthenticatedUser, getConversationMessages);
router.post('/conversations/reply', resolveAuthenticatedUser, sendConversationReply);

export default router;
