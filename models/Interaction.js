const db = require('../config/database');
const { v4: uuidv4 } = require('uuid');

class Like {
  static toggle(userId, targetId, targetType) {
    const existing = db.prepare(
      'SELECT id FROM likes WHERE user_id = ? AND target_id = ? AND target_type = ?'
    ).get(userId, targetId, targetType);

    if (existing) {
      db.prepare('DELETE FROM likes WHERE id = ?').run(existing.id);
      if (targetType === 'post') {
        db.prepare('UPDATE posts SET likes_count = MAX(0, likes_count - 1) WHERE id = ?').run(targetId);
      }
      // Comments: no counter to decrement (likes_count on comment row doesn't exist)
      return { liked: false };
    } else {
      const id = uuidv4();
      db.prepare(
        'INSERT INTO likes (id, user_id, target_id, target_type) VALUES (?, ?, ?, ?)'
      ).run(id, userId, targetId, targetType);
      if (targetType === 'post') {
        db.prepare('UPDATE posts SET likes_count = likes_count + 1 WHERE id = ?').run(targetId);
      }
      // Comments: no counter to increment
      return { liked: true };
    }
  }

  static getPostLikers(postId, limit = 20, offset = 0) {
    return db.prepare(`
      SELECT u.id, u.username, u.display_name, u.avatar, u.is_verified
      FROM likes l
      JOIN users u ON u.id = l.user_id
      WHERE l.target_id = ? AND l.target_type = 'post'
      ORDER BY l.created_at DESC
      LIMIT ? OFFSET ?
    `).all(postId, limit, offset);
  }

  static isLiked(userId, targetId, targetType) {
    const row = db.prepare(
      'SELECT id FROM likes WHERE user_id = ? AND target_id = ? AND target_type = ?'
    ).get(userId, targetId, targetType);
    return !!row;
  }
}

class Comment {
  static create({ postId, userId, content, parentCommentId = null }) {
    const id = uuidv4();
    const parentId = parentCommentId || postId;
    db.prepare(`
      INSERT INTO posts (id, user_id, content, type, parent_id)
      VALUES (?, ?, ?, 'post', ?)
    `).run(id, userId, content, parentId);

    db.prepare('UPDATE posts SET comments_count = comments_count + 1 WHERE id = ?').run(postId);

    return db.prepare(`
      SELECT c.*, u.username, u.display_name, u.avatar, u.is_verified
      FROM posts c
      JOIN users u ON u.id = c.user_id
      WHERE c.id = ?
    `).get(id);
  }

  static delete(commentId, userId) {
    const comment = db.prepare('SELECT * FROM posts WHERE id = ? AND parent_id IS NOT NULL').get(commentId);
    if (!comment || comment.user_id !== userId) return false;

    const childCount = db.prepare('SELECT COUNT(*) as c FROM posts WHERE parent_id = ?').get(commentId).c;
    const deleteOp = db.transaction(() => {
      if (childCount > 0) {
        db.prepare('DELETE FROM posts WHERE parent_id = ?').run(commentId);
      }
      db.prepare('DELETE FROM likes WHERE target_id = ?').run(commentId);
      db.prepare('DELETE FROM posts WHERE id = ?').run(commentId);
      db.prepare('UPDATE posts SET comments_count = MAX(0, comments_count - 1) WHERE id = ?').run(comment.parent_id);
    });
    deleteOp();
    return true;
  }

  static getByPost(postId, currentUserId, limit = 50, offset = 0) {
    return db.prepare(`
      SELECT c.*, u.username, u.display_name, u.avatar, u.is_verified,
             CASE WHEN l.id IS NOT NULL THEN 1 ELSE 0 END as is_liked
      FROM posts c
      JOIN users u ON u.id = c.user_id
      LEFT JOIN likes l ON l.target_id = c.id AND l.target_type = 'comment' AND l.user_id = ?
      WHERE c.parent_id = ? AND c.type = 'post'
      ORDER BY c.created_at ASC
      LIMIT ? OFFSET ?
    `).all(currentUserId, postId, limit, offset);
  }
}

class Follow {
  static sendRequest(followerId, followingId) {
    if (followerId === followingId) return { error: 'Cannot follow yourself' };

    const isBlocked = db.prepare(
      'SELECT id FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)'
    ).get(followerId, followingId, followingId, followerId);
    if (isBlocked) return { error: 'Cannot follow this user' };

    const existing = db.prepare(
      'SELECT id, status FROM follows WHERE follower_id = ? AND following_id = ?'
    ).get(followerId, followingId);

    if (existing) {
      if (existing.status === 'accepted') {
        db.prepare('DELETE FROM follows WHERE id = ?').run(existing.id);
        return { following: false };
      }
      if (existing.status === 'pending') {
        db.prepare('DELETE FROM follows WHERE id = ?').run(existing.id);
        return { following: false, wasPending: true };
      }
    }

    const targetUser = db.prepare('SELECT is_private FROM users WHERE id = ?').get(followingId);
    const id = uuidv4();
    const status = (targetUser && targetUser.is_private) ? 'pending' : 'accepted';

    db.prepare(
      'INSERT INTO follows (id, follower_id, following_id, status) VALUES (?, ?, ?, ?)'
    ).run(id, followerId, followingId, status);

    return { following: true, status };
  }

  static acceptRequest(followerId, followingId) {
    const result = db.prepare(
      "UPDATE follows SET status = 'accepted' WHERE follower_id = ? AND following_id = ? AND status = 'pending'"
    ).run(followerId, followingId);
    return result.changes > 0;
  }

  static rejectRequest(followerId, followingId) {
    const result = db.prepare(
      "DELETE FROM follows WHERE follower_id = ? AND following_id = ? AND status = 'pending'"
    ).run(followerId, followingId);
    return result.changes > 0;
  }

  static getPendingRequests(userId) {
    return db.prepare(`
      SELECT f.id, f.follower_id as user_id, u.username, u.display_name, u.avatar, u.bio, f.created_at
      FROM follows f
      JOIN users u ON u.id = f.follower_id
      WHERE f.following_id = ? AND f.status = 'pending'
      ORDER BY f.created_at DESC
    `).all(userId);
  }

  static isFollowing(followerId, followingId) {
    const row = db.prepare(
      "SELECT id FROM follows WHERE follower_id = ? AND following_id = ? AND status = 'accepted'"
    ).get(followerId, followingId);
    return !!row;
  }

  static getFollowersCount(userId) {
    return db.prepare(
      "SELECT COUNT(*) as count FROM follows WHERE following_id = ? AND status = 'accepted'"
    ).get(userId).count;
  }

  static getFollowingCount(userId) {
    return db.prepare(
      "SELECT COUNT(*) as count FROM follows WHERE follower_id = ? AND status = 'accepted'"
    ).get(userId).count;
  }

  static blockUser(blockerId, blockedId) {
    const op = db.transaction(() => {
      db.prepare('DELETE FROM follows WHERE (follower_id = ? AND following_id = ?) OR (follower_id = ? AND following_id = ?)')
        .run(blockerId, blockedId, blockedId, blockerId);
      const existing = db.prepare('SELECT id FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
        .get(blockerId, blockedId);
      if (!existing) {
        const id = uuidv4();
        db.prepare('INSERT INTO blocks (id, blocker_id, blocked_id) VALUES (?, ?, ?)').run(id, blockerId, blockedId);
      }
    });
    op();
    return { blocked: true };
  }

  static unblockUser(blockerId, blockedId) {
    const result = db.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
      .run(blockerId, blockedId);
    return { unblocked: result.changes > 0 };
  }

  static removeFollower(followerId, followingId) {
    const result = db.prepare(
      "DELETE FROM follows WHERE follower_id = ? AND following_id = ? AND status = 'accepted'"
    ).run(followerId, followingId);
    return { removed: result.changes > 0 };
  }
}

module.exports = { Like, Comment, Follow };