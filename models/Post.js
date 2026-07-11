const db = require('../config/database');
const { v4: uuidv4 } = require('uuid');

class Post {
  static create({ userId, content, image, type = 'post', visibility = 'public', parentId = null }) {
    const id = uuidv4();
    db.prepare(`
      INSERT INTO posts (id, user_id, content, image, type, visibility, parent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, userId, content, image, type, visibility, parentId);
    if (parentId) {
      db.prepare('UPDATE posts SET comments_count = comments_count + 1 WHERE id = ?').run(parentId);
    }
    return this.findById(id);
  }

  static findById(id) {
    return db.prepare(`
      SELECT p.*, u.username, u.display_name, u.avatar, u.is_verified, u.is_private
      FROM posts p
      JOIN users u ON u.id = p.user_id
      WHERE p.id = ?
    `).get(id);
  }

  static getFeed(userId, limit = 20, offset = 0) {
    return db.prepare(`
      SELECT p.*, u.username, u.display_name, u.avatar, u.is_verified,
             CASE WHEN l.id IS NOT NULL THEN 1 ELSE 0 END as is_liked,
             CASE WHEN s.id IS NOT NULL THEN 1 ELSE 0 END as is_saved
      FROM posts p
      JOIN users u ON u.id = p.user_id
      LEFT JOIN follows f ON f.following_id = p.user_id AND f.follower_id = ? AND f.status = 'accepted'
      LEFT JOIN likes l ON l.target_id = p.id AND l.target_type = 'post' AND l.user_id = ?
      LEFT JOIN saved_posts s ON s.post_id = p.id AND s.user_id = ?
      WHERE (p.user_id = ? OR f.id IS NOT NULL OR p.visibility = 'public')
        AND p.type = 'post'
        AND p.parent_id IS NULL
        AND p.user_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)
        AND p.user_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = ?)
      ORDER BY p.is_pinned DESC, p.created_at DESC
      LIMIT ? OFFSET ?
    `).all(userId, userId, userId, userId, userId, userId, limit, offset);
  }

  static getUserPosts(userId, currentUserId, limit = 20, offset = 0) {
    const user = db.prepare('SELECT id, is_private FROM users WHERE id = ?').get(userId);
    if (!user) return [];

    if (user.is_private && userId !== currentUserId) {
      const isFollowing = db.prepare(
        "SELECT id FROM follows WHERE follower_id = ? AND following_id = ? AND status = 'accepted'"
      ).get(currentUserId, userId);
      if (!isFollowing) return [];
    }

    return db.prepare(`
      SELECT p.*, u.username, u.display_name, u.avatar, u.is_verified,
             CASE WHEN l.id IS NOT NULL THEN 1 ELSE 0 END as is_liked,
             CASE WHEN s.id IS NOT NULL THEN 1 ELSE 0 END as is_saved
      FROM posts p
      JOIN users u ON u.id = p.user_id
      LEFT JOIN likes l ON l.target_id = p.id AND l.target_type = 'post' AND l.user_id = ?
      LEFT JOIN saved_posts s ON s.post_id = p.id AND s.user_id = ?
      WHERE p.user_id = ? AND p.type = 'post' AND p.parent_id IS NULL
      ORDER BY p.is_pinned DESC, p.created_at DESC
      LIMIT ? OFFSET ?
    `).all(currentUserId, currentUserId, userId, limit, offset);
  }

  static getReplies(postId, currentUserId, limit = 50, offset = 0) {
    return db.prepare(`
      SELECT c.*, u.username, u.display_name, u.avatar, u.is_verified,
             CASE WHEN l.id IS NOT NULL THEN 1 ELSE 0 END as is_liked
      FROM posts c
      JOIN users u ON u.id = c.user_id
      LEFT JOIN likes l ON l.target_id = c.id AND l.target_type = 'post' AND l.user_id = ?
      WHERE c.parent_id = ?
      ORDER BY c.created_at ASC
      LIMIT ? OFFSET ?
    `).all(currentUserId, postId, limit, offset);
  }

  static update(postId, userIdOrData, data) {
    // Support both: update(id, userId, data) and update(id, data)
    let userId, updateData;
    if (typeof userIdOrData === 'string') {
      userId = userIdOrData;
      updateData = data;
    } else {
      userId = null;
      updateData = userIdOrData;
    }
    const post = userId
      ? db.prepare('SELECT * FROM posts WHERE id = ? AND user_id = ?').get(postId, userId)
      : db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
    if (!post) return null;

    const updates = [];
    const values = [];

    if (content !== undefined && content !== post.content) {
      const editHistory = JSON.parse(post.edit_history || '[]');
      editHistory.push({
        content: post.content,
        edited_at: new Date().toISOString()
      });
      updates.push('content = ?');
      values.push(content);
      updates.push('edit_history = ?');
      values.push(JSON.stringify(editHistory));
      updates.push('is_edited = 1');
    }

    if (visibility !== undefined && visibility !== post.visibility) {
      updates.push('visibility = ?');
      values.push(visibility);
    }

    if (updates.length === 0) return this.findById(postId);

    updates.push("updated_at = datetime('now')");
    values.push(postId);

    db.prepare(`UPDATE posts SET ${updates.join(', ')} WHERE id = ?`).run(...values);
    return this.findById(postId);
  }

  static delete(postId, userId) {
    const post = db.prepare('SELECT * FROM posts WHERE id = ? AND user_id = ?').get(postId, userId);
    if (!post) return false;

    const deleteOp = db.transaction(() => {
      if (post.parent_id) {
        db.prepare('UPDATE posts SET comments_count = MAX(0, comments_count - 1) WHERE id = ?').run(post.parent_id);
      }
      db.prepare('DELETE FROM likes WHERE target_id = ?').run(postId);
      db.prepare('DELETE FROM saved_posts WHERE post_id = ?').run(postId);
      db.prepare('DELETE FROM notifications WHERE target_id = ? AND target_type = ?').run(postId, 'post');
      db.prepare('DELETE FROM posts WHERE id = ?').run(postId);
      db.prepare('DELETE FROM posts WHERE parent_id = ?').run(postId);
    });
    deleteOp();
    return true;
  }

  static togglePin(postId, userId) {
    const post = db.prepare('SELECT * FROM posts WHERE id = ? AND user_id = ?').get(postId, userId);
    if (!post) return false;

    const newPin = post.is_pinned ? 0 : 1;
    const op = db.transaction(() => {
      if (newPin) {
        db.prepare('UPDATE posts SET is_pinned = 0 WHERE user_id = ? AND is_pinned = 1').run(userId);
      }
      db.prepare('UPDATE posts SET is_pinned = ? WHERE id = ?').run(newPin, postId);
    });
    op();
    return newPin;
  }

  static incrementViews(postId) {
    db.prepare('UPDATE posts SET views_count = views_count + 1 WHERE id = ?').run(postId);
  }

  static getSavedPosts(userId, limit = 20, offset = 0) {
    return db.prepare(`
      SELECT p.*, u.username, u.display_name, u.avatar, u.is_verified,
             CASE WHEN l.id IS NOT NULL THEN 1 ELSE 0 END as is_liked,
             1 as is_saved
      FROM saved_posts s
      JOIN posts p ON p.id = s.post_id
      JOIN users u ON u.id = p.user_id
      LEFT JOIN likes l ON l.target_id = p.id AND l.target_type = 'post' AND l.user_id = ?
      WHERE s.user_id = ?
      ORDER BY s.created_at DESC
      LIMIT ? OFFSET ?
    `).all(userId, userId, limit, offset);
  }

  static getTrending(limit = 10) {
    return db.prepare(`
      SELECT p.*, u.username, u.display_name, u.avatar, u.is_verified,
             (p.likes_count * 3 + p.comments_count * 2 + p.views_count) as score
      FROM posts p
      JOIN users u ON u.id = p.user_id
      WHERE p.created_at >= datetime('now', '-7 days')
        AND p.type = 'post'
        AND p.parent_id IS NULL
        AND p.visibility = 'public'
      ORDER BY score DESC
      LIMIT ?
    `).all(limit);
  }

  static getExploreFeed(userId, limit = 30) {
    const trending = this.getTrending(Math.ceil(limit / 2));

    const recs = db.prepare(`
      SELECT * FROM content_recommendations
      WHERE user_id = ?
      ORDER BY weight DESC
      LIMIT ?
    `).all(userId, limit);

    let recommendedPosts = [];
    if (recs.length > 0) {
      const postIds = recs
        .filter(r => r.category && r.category.startsWith('post:'))
        .map(r => r.category.split(':').slice(1).join(':'))
        .filter(Boolean);

      if (postIds.length > 0) {
        const placeholders = postIds.map(() => '?').join(',');
        recommendedPosts = db.prepare(`
          SELECT p.*, u.username, u.display_name, u.avatar, u.is_verified,
                 CASE WHEN l.id IS NOT NULL THEN 1 ELSE 0 END as is_liked,
                 CASE WHEN s.id IS NOT NULL THEN 1 ELSE 0 END as is_saved
          FROM posts p
          JOIN users u ON u.id = p.user_id
          LEFT JOIN likes l ON l.target_id = p.id AND l.target_type = 'post' AND l.user_id = ?
          LEFT JOIN saved_posts s ON s.post_id = p.id AND s.user_id = ?
          WHERE p.id IN (${placeholders})
            AND p.visibility = 'public'
            AND p.parent_id IS NULL
            AND p.type = 'post'
        `).all(userId, userId, ...postIds);
      }
    }

    const blockedIds = new Set(
      db.prepare('SELECT blocked_id FROM blocks WHERE blocker_id = ?').all(userId).map(b => b.blocked_id)
    );
    const blockedBy = new Set(
      db.prepare('SELECT blocker_id FROM blocks WHERE blocked_id = ?').all(userId).map(b => b.blocker_id)
    );

    const seen = new Set();
    const result = [];
    const allPosts = [...trending, ...recommendedPosts];
    for (const post of allPosts) {
      if (
        !seen.has(post.id) &&
        post.user_id !== userId &&
        !blockedIds.has(post.user_id) &&
        !blockedBy.has(post.user_id)
      ) {
        seen.add(post.id);
        result.push(post);
      }
    }

    return result.slice(0, limit);
  }
}

module.exports = Post;