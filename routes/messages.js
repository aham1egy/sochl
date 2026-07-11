const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { Message, Notification } = require('../models/Social');
const User = require('../models/User');
const db = require('../config/database');

// ============================================================
// AES-256-GCM Encryption helpers
// ============================================================
const ALGO = 'aes-256-gcm';

function encrypt(text, key) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(ALGO, Buffer.from(key, 'hex'), iv);
  let enc = cipher.update(text, 'utf8', 'hex');
  enc += cipher.final('hex');
  const tag = cipher.getAuthTag();
  return { encrypted: enc, iv: iv.toString('hex'), tag: tag.toString('hex') };
}

function decrypt(enc, key, iv, tag) {
  const decipher = crypto.createDecipheriv(ALGO, Buffer.from(key, 'hex'), Buffer.from(iv, 'hex'));
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  let dec = decipher.update(enc, 'hex', 'utf8');
  dec += decipher.final('utf8');
  return dec;
}

/**
 * Decrypt a single message object if it has encryption fields
 */
function decryptMessage(msg) {
  if (!msg || !msg.iv || msg.iv.indexOf(':') === -1) return msg;
  try {
    const conv = db.prepare('SELECT encryption_key FROM conversations WHERE id = ?').get(msg.conversation_id);
    if (!conv || !conv.encryption_key) return msg;
    const parts = msg.iv.split(':');
    const iv = parts[0];
    const tag = parts[1];
    const decipher = crypto.createDecipheriv(ALGO, Buffer.from(conv.encryption_key, 'hex'), Buffer.from(iv, 'hex'));
    decipher.setAuthTag(Buffer.from(tag, 'hex'));
    let dec = decipher.update(msg.content, 'hex', 'utf8');
    dec += decipher.final('utf8');
    return { ...msg, content: dec };
  } catch (err) {
    return msg;
  }
}

/**
 * Decrypt an array of messages
 */
function decryptMessages(messages) {
  return messages.map(decryptMessage);
}

// ============================================================
// Routes
// ============================================================

// GET / - Conversations list
router.get('/', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');

  try {
    const conversations = Message.getConversations(req.user.id);
    res.render('messages', {
      conversations,
      suggestions: [],
      friendRequests: [],
      followRequests: [],
      activeConversation: null,
      messages: [],
      user: req.user
    });
  } catch (err) {
    console.error('Get conversations error:', err);
    res.redirect('/');
  }
});

// GET /c/:username - Get or create conversation by username
router.get('/c/:username', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');
  try {
    const targetUser = User.findByUsername(req.params.username);
    if (!targetUser) return res.redirect('/messages');
    
    const [p1, p2] = [req.user.id, targetUser.id].sort();
    let conv = db.prepare('SELECT * FROM conversations WHERE participant1 = ? AND participant2 = ?').get(p1, p2);
    if (!conv) {
      const { v4: uuidv4 } = require('uuid');
      const encKey = crypto.randomBytes(32).toString('hex');
      const id = uuidv4();
      db.prepare('INSERT INTO conversations (id, participant1, participant2, encryption_key) VALUES (?, ?, ?, ?)').run(id, p1, p2, encKey);
      conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
    }
    
    // Redirect to the conversation by ID
    res.redirect('/messages/' + conv.id);
  } catch (err) {
    console.error('Get conversation by username error:', err);
    res.redirect('/messages');
  }
});

// GET /:conversationId - View conversation with decrypted messages
router.get('/:conversationId', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');

  try {
    const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(req.params.conversationId);
    if (!conv || (conv.participant1 !== req.user.id && conv.participant2 !== req.user.id)) {
      return res.redirect('/messages');
    }

    // Mark messages as read
    Message.markAsRead(req.params.conversationId, req.user.id);

    // Get messages and decrypt them
    const messages = Message.getMessages(req.params.conversationId, req.user.id);
    const decryptedMessages = decryptMessages(messages);

    const conversations = Message.getConversations(req.user.id);
    const otherUserId = conv.participant1 === req.user.id ? conv.participant2 : conv.participant1;
    const otherUser = User.findById(otherUserId);

    res.render('messages', {
      conversations,
      messages: decryptedMessages,
      activeConversation: conv,
      otherUser,
      user: req.user
    });
  } catch (err) {
    console.error('Get conversation error:', err);
    res.redirect('/messages');
  }
});

// POST /start/:userId - Start or get existing conversation
router.post('/start/:userId', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    // Check privacy: can this user receive messages?
    const targetUser = User.findById(req.params.userId);
    if (!targetUser) return res.status(404).json({ error: 'المستخدم غير موجود' });

    if (targetUser.allow_messages_from === 'nobody') {
      return res.status(403).json({ error: 'هذا المستخدم لا يستقبل رسائل' });
    }

    if (targetUser.allow_messages_from === 'friends') {
      const { FriendRequest } = require('../models/Social');
      const areFriends = FriendRequest.areFriends(req.user.id, req.params.userId);
      if (!areFriends) {
        return res.status(403).json({ error: 'يمكنك فقط مراسلة الأصدقاء' });
      }
    }

    const conv = Message.getOrCreateConversation(req.user.id, req.params.userId);

    // If this is a new conversation, generate and store an encryption key
    if (conv.isNew || !conv.encryption_key) {
      const encKey = crypto.randomBytes(32).toString('hex');
      db.prepare('UPDATE conversations SET encryption_key = ? WHERE id = ?')
        .run(encKey, conv.id);
      conv.encryption_key = encKey;
    }

    res.json({ conversationId: conv.id });
  } catch (err) {
    console.error('Start conversation error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /:conversationId/send - Send encrypted message
router.post('/:conversationId/send', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(req.params.conversationId);
    if (!conv || (conv.participant1 !== req.user.id && conv.participant2 !== req.user.id)) {
      return res.status(403).json({ error: 'غير مصرح' });
    }

    const content = req.body.content || '';
    if (!content.trim() && !req.body.fileUrl) {
      return res.status(400).json({ error: 'الرسالة مطلوبة' });
    }

    const messageType = req.body.messageType || 'text';
    const fileUrl = req.body.fileUrl || '';

    // Encrypt the message content if there's an encryption key
    let sendContent = content;
    let encryptionIv = null;
    let encryptionTag = null;
    let isEncrypted = false;

    if (conv.encryption_key && messageType === 'text' && content.trim()) {
      const encrypted = encrypt(content.trim(), conv.encryption_key);
      sendContent = encrypted.encrypted;
      encryptionIv = encrypted.iv;
      encryptionTag = encrypted.tag;
      isEncrypted = true;
    }

    // Store the message
    const msg = Message.send(
      req.params.conversationId,
      req.user.id,
      sendContent,
      messageType,
      fileUrl
    );

    // Store encryption metadata if encrypted
    if (isEncrypted && msg.id) {
      // Store the tag as part of the IV field (iv:tag format)
      db.prepare(
        'UPDATE messages SET iv = ? WHERE id = ?'
      ).run(encryptionIv + ':' + encryptionTag, msg.id);
    }

    // Get recipient
    const recipientId = conv.participant1 === req.user.id ? conv.participant2 : conv.participant1;

    // Create notification for recipient
    Notification.create(
      recipientId,
      req.user.id,
      'message',
      req.params.conversationId,
      'conversation',
      messageType === 'image' ? '📷 أرسل لك صورة'
        : messageType === 'file' ? '📎 أرسل لك ملف'
        : content.substring(0, 50)
    );

    // Notify via WebSocket (send decrypted content to recipient)
    if (global.wss) {
      const wsData = JSON.stringify({
        type: 'new_message',
        conversationId: req.params.conversationId,
        recipientId: recipientId,
        message: {
          ...msg,
          content: isEncrypted ? content.trim() : content,
          username: req.user.username,
          display_name: req.user.display_name,
          avatar: req.user.avatar
        }
      });
      global.wss.clients.forEach(client => {
        if (client.readyState === 1) client.send(wsData);
      });
    }

    // Return decrypted content to sender
    const responseMsg = {
      ...msg,
      content: isEncrypted ? content.trim() : content
    };

    res.json(responseMsg);
  } catch (err) {
    console.error('Send message error:', err);
    res.status(500).json({ error: 'حدث خطأ أثناء إرسال الرسالة' });
  }
});

// POST /message/:messageId/delete - Soft delete message
router.post('/message/:messageId/delete', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const success = Message.deleteMessage(req.params.messageId, req.user.id);
    res.json({ success });
  } catch (err) {
    console.error('Delete message error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

module.exports = router;