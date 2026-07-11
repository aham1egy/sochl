const db = require('../config/database');
const { v4: uuidv4 } = require('uuid');

class UserActivity {
  static track(userId, actionType, targetId = '', targetType = '', metadata = {}) {
    const id = uuidv4();
    db.prepare(`
      INSERT INTO user_activity (id, user_id, action_type, target_id, target_type, metadata)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, userId, actionType, targetId, targetType, JSON.stringify(metadata));
    return { id };
  }

  static getUserActivity(userId, limit = 50, offset = 0) {
    return db.prepare(`
      SELECT *
      FROM user_activity
      WHERE user_id = ?
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `).all(userId, limit, offset);
  }

  static getPostStats(postId) {
    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
    if (!post) return null;

    const viewsOverTime = db.prepare(`
      SELECT date(created_at) as date, COUNT(*) as count
      FROM user_activity
      WHERE target_id = ? AND action_type = 'view_post' AND created_at >= datetime('now', '-7 days')
      GROUP BY date(created_at)
      ORDER BY date ASC
    `).all(postId);

    const recentLikes = db.prepare(`
      SELECT u.id, u.username, u.display_name, u.avatar
      FROM likes l
      JOIN users u ON u.id = l.user_id
      WHERE l.target_id = ? AND l.target_type = 'post'
      ORDER BY l.created_at DESC
      LIMIT 5
    `).all(postId);

    return {
      post: {
        id: post.id,
        content: post.content,
        views_count: post.views_count,
        likes_count: post.likes_count,
        comments_count: post.comments_count,
        reposts_count: post.reposts_count,
        created_at: post.created_at
      },
      views_over_time: viewsOverTime,
      recent_likes: recentLikes,
      total_likes: post.likes_count,
      total_comments: post.comments_count,
      total_views: post.views_count
    };
  }

  static getUserDashboard(userId) {
    const totalPosts = db.prepare(
      "SELECT COUNT(*) as count FROM posts WHERE user_id = ? AND type = 'post' AND parent_id IS NULL"
    ).get(userId).count;

    const totalLikesReceived = db.prepare(
      'SELECT COALESCE(SUM(likes_count), 0) as total FROM posts WHERE user_id = ?'
    ).get(userId).total;

    const totalCommentsReceived = db.prepare(
      'SELECT COALESCE(SUM(comments_count), 0) as total FROM posts WHERE user_id = ?'
    ).get(userId).total;

    const totalViews = db.prepare(
      'SELECT COALESCE(SUM(views_count), 0) as total FROM posts WHERE user_id = ?'
    ).get(userId).total;

    const totalFollowers = db.prepare(
      "SELECT COUNT(*) as count FROM follows WHERE following_id = ? AND status = 'accepted'"
    ).get(userId).count;

    const totalFollowing = db.prepare(
      "SELECT COUNT(*) as count FROM follows WHERE follower_id = ? AND status = 'accepted'"
    ).get(userId).count;

    const profileViews = db.prepare(
      "SELECT COUNT(*) as count FROM user_activity WHERE target_id = ? AND action_type = 'profile_view'"
    ).get(userId).count;

    const mostLikedPost = db.prepare(`
      SELECT id, content, image, likes_count, comments_count, views_count, created_at
      FROM posts WHERE user_id = ? AND likes_count > 0
      ORDER BY likes_count DESC LIMIT 1
    `).get(userId);

    const mostViewedPost = db.prepare(`
      SELECT id, content, image, likes_count, comments_count, views_count, created_at
      FROM posts WHERE user_id = ? AND views_count > 0
      ORDER BY views_count DESC LIMIT 1
    `).get(userId);

    const activityThisWeek = db.prepare(`
      SELECT date(created_at) as date, COUNT(*) as count
      FROM user_activity
      WHERE user_id = ? AND created_at >= datetime('now', '-7 days')
      GROUP BY date(created_at)
      ORDER BY date ASC
    `).all(userId);

    return {
      total_posts: totalPosts,
      total_likes_received: totalLikesReceived,
      total_comments_received: totalCommentsReceived,
      total_views: totalViews,
      total_followers: totalFollowers,
      total_following: totalFollowing,
      profile_views: profileViews,
      most_liked_post: mostLikedPost || null,
      most_viewed_post: mostViewedPost || null,
      activity_this_week: activityThisWeek
    };
  }
}

class ContentEngine {
  static trackInteraction(userId, targetId, targetType, action) {
    const weightMap = { like: 3, comment: 2, view: 1, share: 4 };
    const weight = weightMap[action] || 1;
    const category = `${targetType}:${targetId}`;

    const existing = db.prepare(
      'SELECT id, weight FROM content_recommendations WHERE user_id = ? AND category = ?'
    ).get(userId, category);

    if (existing) {
      db.prepare(`
        UPDATE content_recommendations SET weight = weight + ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(weight, existing.id);
    } else {
      const id = uuidv4();
      db.prepare(`
        INSERT INTO content_recommendations (id, user_id, category, weight)
        VALUES (?, ?, ?, ?)
      `).run(id, userId, category, weight);
    }
  }

  static getRecommendations(userId, limit = 20) {
    const recs = db.prepare(`
      SELECT * FROM content_recommendations
      WHERE user_id = ?
      ORDER BY weight DESC
      LIMIT ?
    `).all(userId, limit * 2);

    const postEntries = recs.filter(r => r.category && r.category.startsWith('post:'));
    if (postEntries.length === 0) return [];

    const postIds = postEntries
      .map(r => r.category.split(':').slice(1).join(':'))
      .filter(Boolean);

    if (postIds.length === 0) return [];

    const placeholders = postIds.map(() => '?').join(',');
    const blockedIds = new Set(
      db.prepare('SELECT blocked_id FROM blocks WHERE blocker_id = ?').all(userId).map(b => b.blocked_id)
    );

    return db.prepare(`
      SELECT p.*, u.username, u.display_name, u.avatar, u.is_verified,
             (SELECT cr.weight FROM content_recommendations cr
              WHERE cr.user_id = ? AND cr.category = 'post:' || p.id) as relevance_score
      FROM posts p
      JOIN users u ON u.id = p.user_id
      WHERE p.id IN (${placeholders})
        AND p.visibility = 'public'
        AND p.parent_id IS NULL
        AND p.type = 'post'
        AND p.user_id NOT IN (SELECT value FROM json_each(?))
      ORDER BY relevance_score DESC
      LIMIT ?
    `).all(userId, JSON.stringify([...blockedIds]), ...postIds, limit);
  }

  static getTrendingTags(limit = 20) {
    const posts = db.prepare(`
      SELECT content FROM posts
      WHERE created_at >= datetime('now', '-7 days')
        AND type = 'post'
        AND parent_id IS NULL
        AND visibility = 'public'
      ORDER BY (likes_count * 3 + comments_count * 2 + views_count) DESC
      LIMIT 200
    `).all();

    const tagCounts = {};
    for (const post of posts) {
      const tags = (post.content || '').match(/#[\w\u0600-\u06FF]+/g) || [];
      for (const tag of tags) {
        const normalized = tag.toLowerCase();
        tagCounts[normalized] = (tagCounts[normalized] || 0) + 1;
      }
    }

    return Object.entries(tagCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([tag, count]) => ({ tag, count }));
  }

  static getForYouFeed(userId, limit = 20) {
    const followedPosts = db.prepare(`
      SELECT p.*, u.username, u.display_name, u.avatar, u.is_verified,
             CASE WHEN l.id IS NOT NULL THEN 1 ELSE 0 END as is_liked,
             CASE WHEN s.id IS NOT NULL THEN 1 ELSE 0 END as is_saved,
             'followed' as source
      FROM posts p
      JOIN users u ON u.id = p.user_id
      JOIN follows f ON f.following_id = p.user_id AND f.follower_id = ? AND f.status = 'accepted'
      LEFT JOIN likes l ON l.target_id = p.id AND l.target_type = 'post' AND l.user_id = ?
      LEFT JOIN saved_posts s ON s.post_id = p.id AND s.user_id = ?
      WHERE p.type = 'post' AND p.parent_id IS NULL
      ORDER BY p.created_at DESC
      LIMIT ?
    `).all(userId, userId, userId, limit);

    const recommended = this.getRecommendations(userId, Math.ceil(limit / 2));

    const trending = db.prepare(`
      SELECT p.*, u.username, u.display_name, u.avatar, u.is_verified,
             (p.likes_count * 3 + p.comments_count * 2 + p.views_count) as score
      FROM posts p
      JOIN users u ON u.id = p.user_id
      WHERE p.created_at >= datetime('now', '-3 days')
        AND p.type = 'post'
        AND p.parent_id IS NULL
        AND p.visibility = 'public'
        AND p.user_id != ?
        AND p.user_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)
        AND p.user_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = ?)
      ORDER BY score DESC
      LIMIT ?
    `).all(userId, userId, userId, Math.ceil(limit / 3));

    const seen = new Set();
    const result = [];

    for (const post of [...followedPosts, ...recommended, ...trending]) {
      if (!seen.has(post.id)) {
        seen.add(post.id);
        result.push(post);
      }
    }

    return result.slice(0, limit);
  }
}

module.exports = { UserActivity, ContentEngine };