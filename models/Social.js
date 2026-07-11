const db = require('../config/database');
const { v4: uuidv4 } = require('uuid');

class Message {
  static getOrCreateConversation(userId1, userId2) {
    const [p1, p2] = [userId1, userId2].sort();
    let conv = db.prepare('SELECT * FROM conversations WHERE participant1 = ? AND participant2 = ?').get(p1, p2);

    if (!conv) {
      const id = uuidv4();
      db.prepare('INSERT INTO conversations (id, participant1, participant2) VALUES (?, ?, ?)').run(id, p1, p2);
      conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
    }
    return conv;
  }

  static send(conversationId, senderId, content, messageType = 'text', fileUrl = '', iv = '') {
    const id = uuidv4();
    db.prepare(`
      INSERT INTO messages (id, conversation_id, sender_id, content, message_type, file_url, iv)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, conversationId, senderId, content, messageType, fileUrl, iv);

    const preview = messageType === 'image' ? '📷 Photo'
      : messageType === 'file' ? '📎 File'
      : messageType === 'voice' ? '🎤 Voice'
      : messageType === 'system' ? '⚙️ System'
      : content;

    db.prepare(`
      UPDATE conversations SET last_message = ?, last_message_at = datetime('now') WHERE id = ?
    `).run(preview, conversationId);

    return { id, conversation_id: conversationId, sender_id: senderId, content, message_type: messageType, file_url: fileUrl };
  }

  static getMessages(conversationId, userId, limit = 50, offset = 0) {
    return db.prepare(`
      SELECT m.*, u.username, u.display_name, u.avatar
      FROM messages m
      JOIN users u ON u.id = m.sender_id
      WHERE m.conversation_id = ? AND m.is_deleted = 0
      ORDER BY m.created_at ASC
      LIMIT ? OFFSET ?
    `).all(conversationId, limit, offset);
  }

  static getConversations(userId, limit = 30, offset = 0) {
    return db.prepare(`
      SELECT c.*,
             u.id as other_user_id, u.username as other_username,
             u.display_name as other_display_name, u.avatar as other_avatar,
             u.online_status as other_online_status, u.last_seen as other_last_seen,
             u.allow_messages_from, u.is_private,
             (SELECT COUNT(*) FROM messages m
              WHERE m.conversation_id = c.id
                AND m.sender_id != ?
                AND m.is_read = 0
                AND m.is_deleted = 0
             ) as unread_count
      FROM conversations c
      JOIN users u ON u.id = CASE WHEN c.participant1 = ? THEN c.participant2 ELSE c.participant1 END
      WHERE c.participant1 = ? OR c.participant2 = ?
      ORDER BY c.last_message_at DESC
      LIMIT ? OFFSET ?
    `).all(userId, userId, userId, userId, limit, offset);
  }

  static markAsRead(conversationId, userId) {
    db.prepare(`
      UPDATE messages SET is_read = 1
      WHERE conversation_id = ? AND sender_id != ? AND is_read = 0 AND is_deleted = 0
    `).run(conversationId, userId);
  }

  static deleteMessage(messageId, userId) {
    const msg = db.prepare('SELECT * FROM messages WHERE id = ? AND sender_id = ?').get(messageId, userId);
    if (!msg) return false;
    db.prepare('UPDATE messages SET is_deleted = 1, content = ? WHERE id = ?')
      .run('This message has been deleted', messageId);
    return true;
  }

  static getUnreadCount(userId) {
    return db.prepare(`
      SELECT COUNT(*) as count
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE (c.participant1 = ? OR c.participant2 = ?)
        AND m.sender_id != ?
        AND m.is_read = 0
        AND m.is_deleted = 0
    `).get(userId, userId, userId).count;
  }
}

class Notification {
  static create(userId, actorId, type, targetId = '', targetType = '', message = '') {
    const id = uuidv4();
    db.prepare(`
      INSERT INTO notifications (id, user_id, actor_id, type, target_id, target_type, message)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, userId, actorId, type, targetId, targetType, message);
    return id;
  }

  static getUserNotifications(userId, limit = 30, offset = 0) {
    return db.prepare(`
      SELECT n.*, u.username, u.display_name, u.avatar, u.is_verified
      FROM notifications n
      LEFT JOIN users u ON u.id = n.actor_id
      WHERE n.user_id = ?
      ORDER BY n.created_at DESC
      LIMIT ? OFFSET ?
    `).all(userId, limit, offset);
  }

  static markAsRead(userId) {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0').run(userId);
  }

  static markOneAsRead(notificationId, userId) {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?')
      .run(notificationId, userId);
  }

  static getUnreadCount(userId) {
    return db.prepare('SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0')
      .get(userId).count;
  }

  static deleteAll(userId) {
    db.prepare('DELETE FROM notifications WHERE user_id = ?').run(userId);
  }
}

class FriendRequest {
  static send(senderId, receiverId, message = '') {
    const existing = db.prepare(
      'SELECT id, status FROM friend_requests WHERE sender_id = ? AND receiver_id = ?'
    ).get(senderId, receiverId);

    if (existing) {
      if (existing.status === 'pending') {
        db.prepare('DELETE FROM friend_requests WHERE id = ?').run(existing.id);
        return { sent: false, cancelled: true };
      }
      if (existing.status === 'accepted') {
        return { error: 'Already friends' };
      }
      return { error: 'Request already handled' };
    }

    const id = uuidv4();
    db.prepare(
      'INSERT INTO friend_requests (id, sender_id, receiver_id, message) VALUES (?, ?, ?, ?)'
    ).run(id, senderId, receiverId, message);
    return { sent: true, id };
  }

  static accept(requestId, receiverId) {
    const result = db.prepare(`
      UPDATE friend_requests SET status = 'accepted', updated_at = datetime('now')
      WHERE id = ? AND receiver_id = ? AND status = 'pending'
    `).run(requestId, receiverId);
    return result.changes > 0;
  }

  static reject(requestId, receiverId) {
    const result = db.prepare(`
      UPDATE friend_requests SET status = 'rejected', updated_at = datetime('now')
      WHERE id = ? AND receiver_id = ? AND status = 'pending'
    `).run(requestId, receiverId);
    return result.changes > 0;
  }

  static getPending(userId) {
    return db.prepare(`
      SELECT fr.*, u.username, u.display_name, u.avatar, u.bio, u.is_verified
      FROM friend_requests fr
      JOIN users u ON u.id = fr.sender_id
      WHERE fr.receiver_id = ? AND fr.status = 'pending'
      ORDER BY fr.created_at DESC
    `).all(userId);
  }

  static getSent(userId) {
    return db.prepare(`
      SELECT fr.*, u.username, u.display_name, u.avatar, u.is_verified
      FROM friend_requests fr
      JOIN users u ON u.id = fr.receiver_id
      WHERE fr.sender_id = ? AND fr.status = 'pending'
      ORDER BY fr.created_at DESC
    `).all(userId);
  }

  static getFriends(userId) {
    return db.prepare(`
      SELECT u.id, u.username, u.display_name, u.avatar, u.bio,
             u.online_status, u.last_seen, u.is_verified,
             fr.created_at as became_friends_at
      FROM friend_requests fr
      JOIN users u ON u.id = CASE WHEN fr.sender_id = ? THEN fr.receiver_id ELSE fr.sender_id END
      WHERE (fr.sender_id = ? OR fr.receiver_id = ?) AND fr.status = 'accepted'
      ORDER BY u.display_name ASC
    `).all(userId, userId, userId);
  }

  static areFriends(userId1, userId2) {
    const row = db.prepare(`
      SELECT id FROM friend_requests
      WHERE ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
        AND status = 'accepted'
    `).get(userId1, userId2, userId2, userId1);
    return !!row;
  }

  static removeFriend(userId1, userId2) {
    db.prepare(`
      DELETE FROM friend_requests
      WHERE ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
        AND status = 'accepted'
    `).run(userId1, userId2, userId2, userId1);
    return { removed: true };
  }
}

module.exports = { Message, Notification, FriendRequest };