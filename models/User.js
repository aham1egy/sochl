const db = require('../config/database');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');

class User {
  static create({ username, email, password, display_name }) {
    const id = uuidv4();
    const hashedPassword = bcrypt.hashSync(password, 12);
    db.prepare(`
      INSERT INTO users (id, username, email, password, display_name)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, username, email, hashedPassword, display_name || username);
    return this.findById(id);
  }

  static findById(id) {
    return db.prepare(`
      SELECT id, username, email, display_name, bio, avatar, cover_photo,
             website, location, birth_date, gender, is_verified, is_private,
             online_status, last_seen, theme, language,
             allow_mentions, allow_messages_from, show_online_status, show_activity,
             created_at, updated_at
      FROM users WHERE id = ?
    `).get(id);
  }

  static findByUsername(username) {
    return db.prepare(`
      SELECT id, username, email, password, display_name, bio, avatar, cover_photo,
             website, location, birth_date, gender, is_verified, is_private,
             online_status, last_seen, theme, language,
             allow_mentions, allow_messages_from, show_online_status, show_activity,
             created_at, updated_at
      FROM users WHERE username = ?
    `).get(username);
  }

  static findByEmail(email) {
    return db.prepare(`
      SELECT id, username, email, password, display_name, bio, avatar, cover_photo,
             website, location, birth_date, gender, is_verified, is_private,
             online_status, last_seen, theme, language,
             allow_mentions, allow_messages_from, show_online_status, show_activity,
             created_at, updated_at
      FROM users WHERE email = ?
    `).get(email);
  }

  static verifyPassword(password, hashedPassword) {
    return bcrypt.compareSync(password, hashedPassword);
  }

  static update(id, data) {
    const allowed = [
      'display_name', 'bio', 'avatar', 'cover_photo', 'website', 'location',
      'birth_date', 'gender', 'is_private', 'theme', 'language',
      'allow_mentions', 'allow_messages_from', 'show_online_status', 'show_activity'
    ];
    const fields = [];
    const values = [];
    for (const [key, val] of Object.entries(data)) {
      if (allowed.includes(key) && val !== undefined) {
        fields.push(`${key} = ?`);
        values.push(val);
      }
    }
    if (fields.length === 0) return null;
    fields.push("updated_at = datetime('now')");
    values.push(id);
    db.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    return this.findById(id);
  }

  static updateOnlineStatus(id, status) {
    db.prepare("UPDATE users SET online_status = ?, last_seen = datetime('now') WHERE id = ?")
      .run(status, id);
  }

  static search(query, currentUserId, limit = 20, offset = 0) {
    const term = `%${query}%`;
    return db.prepare(`
      SELECT u.id, u.username, u.display_name, u.avatar, u.bio, u.is_verified, u.is_private,
             (SELECT COUNT(*) FROM follows WHERE following_id = u.id AND status = 'accepted') as followers_count,
             (SELECT COUNT(*) FROM follows WHERE follower_id = u.id AND status = 'accepted') as following_count,
             CASE WHEN f.id IS NOT NULL THEN 1 ELSE 0 END as is_following,
             CASE WHEN fr.id IS NOT NULL AND fr.status = 'pending' THEN 1 ELSE 0 END as has_pending_request
      FROM users u
      LEFT JOIN follows f ON f.follower_id = ? AND f.following_id = u.id AND f.status = 'accepted'
      LEFT JOIN friend_requests fr ON fr.sender_id = ? AND fr.receiver_id = u.id AND fr.status = 'pending'
      WHERE u.id != ?
        AND (u.username LIKE ? OR u.display_name LIKE ?)
        AND u.id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)
        AND u.id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = ?)
      ORDER BY u.is_verified DESC, followers_count DESC
      LIMIT ? OFFSET ?
    `).all(currentUserId, currentUserId, currentUserId, term, term, currentUserId, currentUserId, limit, offset);
  }

  static getSuggestions(userId, limit = 10) {
    return db.prepare(`
      SELECT u.id, u.username, u.display_name, u.avatar, u.bio, u.is_verified,
             (SELECT COUNT(*) FROM follows WHERE following_id = u.id AND status = 'accepted') as followers_count,
             (SELECT COUNT(*)
                FROM follows f1
                WHERE f1.follower_id = ?
                  AND f1.status = 'accepted'
                  AND f1.following_id IN (
                    SELECT f2.following_id FROM follows f2
                    WHERE f2.follower_id = u.id AND f2.status = 'accepted'
                  )
             ) as mutual_follows,
             CASE WHEN f.id IS NOT NULL THEN 1 ELSE 0 END as is_following
      FROM users u
      LEFT JOIN follows f ON f.follower_id = ? AND f.following_id = u.id
      WHERE u.id != ?
        AND u.id NOT IN (SELECT following_id FROM follows WHERE follower_id = ?)
        AND u.id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)
        AND u.id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = ?)
      ORDER BY mutual_follows DESC, followers_count DESC, RANDOM()
      LIMIT ?
    `).all(userId, userId, userId, userId, userId, userId, limit);
  }

  static getFollowers(userId, currentUserId, limit = 20, offset = 0) {
    return db.prepare(`
      SELECT u.id, u.username, u.display_name, u.avatar, u.bio, u.is_verified,
             f.created_at as followed_at,
             CASE WHEN fr.id IS NOT NULL THEN 1 ELSE 0 END as is_following_back
      FROM follows f
      JOIN users u ON u.id = f.follower_id
      LEFT JOIN follows fr ON fr.follower_id = ? AND fr.following_id = f.follower_id AND fr.status = 'accepted'
      WHERE f.following_id = ? AND f.status = 'accepted'
      ORDER BY f.created_at DESC
      LIMIT ? OFFSET ?
    `).all(currentUserId, userId, limit, offset);
  }

  static getFollowing(userId, currentUserId, limit = 20, offset = 0) {
    return db.prepare(`
      SELECT u.id, u.username, u.display_name, u.avatar, u.bio, u.is_verified,
             f.created_at as followed_at,
             CASE WHEN u.id = ? THEN 1 ELSE
               CASE WHEN back.id IS NOT NULL THEN 1 ELSE 0 END
             END as is_self
      FROM follows f
      JOIN users u ON u.id = f.following_id
      LEFT JOIN follows back ON back.follower_id = ? AND back.following_id = u.id AND back.status = 'accepted'
      WHERE f.follower_id = ? AND f.status = 'accepted'
      ORDER BY f.created_at DESC
      LIMIT ? OFFSET ?
    `).all(currentUserId, currentUserId, userId, limit, offset);
  }

  static getMutuals(userId1, userId2) {
    return db.prepare(`
      SELECT u.id, u.username, u.display_name, u.avatar, u.is_verified
      FROM follows f1
      JOIN follows f2 ON f1.following_id = f2.following_id
      JOIN users u ON u.id = f1.following_id
      WHERE f1.follower_id = ? AND f2.follower_id = ?
        AND f1.status = 'accepted' AND f2.status = 'accepted'
      LIMIT 5
    `).all(userId1, userId2);
  }

  static getStats(userId) {
    const posts = db.prepare('SELECT COUNT(*) as count FROM posts WHERE user_id = ? AND type = ? AND parent_id IS NULL')
      .get(userId, 'post');
    const followers = db.prepare("SELECT COUNT(*) as count FROM follows WHERE following_id = ? AND status = 'accepted'")
      .get(userId);
    const following = db.prepare("SELECT COUNT(*) as count FROM follows WHERE follower_id = ? AND status = 'accepted'")
      .get(userId);
    return { posts: posts.count, followers: followers.count, following: following.count };
  }

  static getBlockedUsers(userId, limit = 50, offset = 0) {
    return db.prepare(`
      SELECT b.id, b.blocked_id, b.created_at,
             u.username, u.display_name, u.avatar
      FROM blocks b
      JOIN users u ON u.id = b.blocked_id
      WHERE b.blocker_id = ?
      ORDER BY b.created_at DESC
      LIMIT ? OFFSET ?
    `).all(userId, limit, offset);
  }

  static isBlockedBy(userId, otherId) {
    const row = db.prepare('SELECT id FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
      .get(otherId, userId);
    return !!row;
  }

  static isBlocked(otherId, userId) {
    const row = db.prepare('SELECT id FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
      .get(userId, otherId);
    return !!row;
  }

  static deleteAccount(userId) {
    const deleteOps = db.transaction(() => {
      db.prepare('DELETE FROM user_activity WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM content_recommendations WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM notifications WHERE user_id = ? OR actor_id = ?').run(userId, userId);
      db.prepare('DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE participant1 = ? OR participant2 = ?)')
        .run(userId, userId);
      db.prepare('DELETE FROM conversations WHERE participant1 = ? OR participant2 = ?').run(userId, userId);
      db.prepare('DELETE FROM friend_requests WHERE sender_id = ? OR receiver_id = ?').run(userId, userId);
      db.prepare('DELETE FROM saved_posts WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM likes WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM follows WHERE follower_id = ? OR following_id = ?').run(userId, userId);
      db.prepare('DELETE FROM blocks WHERE blocker_id = ? OR blocked_id = ?').run(userId, userId);
      db.prepare('DELETE FROM posts WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    });
    deleteOps();
    return { success: true };
  }

  static getPrivacySettings(userId) {
    return db.prepare(`
      SELECT is_private, allow_mentions, allow_messages_from, show_online_status, show_activity
      FROM users WHERE id = ?
    `).get(userId);
  }

  static updatePrivacySettings(userId, data) {
    const allowed = ['is_private', 'allow_mentions', 'allow_messages_from', 'show_online_status', 'show_activity'];
    const fields = [];
    const values = [];
    for (const [key, val] of Object.entries(data)) {
      if (allowed.includes(key) && val !== undefined) {
        fields.push(`${key} = ?`);
        values.push(val);
      }
    }
    if (fields.length === 0) return null;
    fields.push("updated_at = datetime('now')");
    values.push(userId);
    db.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    return this.getPrivacySettings(userId);
  }
}

module.exports = User;