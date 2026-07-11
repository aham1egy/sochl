const express = require('express');
const router = express.Router();
const User = require('../models/User');
const Post = require('../models/Post');
const { ContentEngine } = require('../models/Analytics');
const { UserActivity } = require('../models/Analytics');
const db = require('../config/database');

// GET / - Search with deep filters
router.get('/', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');

  const q = req.query.q?.trim();
  const type = req.query.type || 'all';       // all / users / posts / hashtags
  const sort = req.query.sort || 'recent';     // recent / popular
  const after = req.query.after || null;       // date filter (ISO string)
  const before = req.query.before || null;     // date filter (ISO string)

  // ============================================================
  // No query: show trending + suggestions
  // ============================================================
  if (!q) {
    let trendingPosts = [];
    let trendingTags = [];
    let suggestions = [];

    try {
      trendingPosts = Post.getTrending(10);
      trendingTags = ContentEngine.getTrendingTags(20);
      suggestions = User.getSuggestions(req.user.id, 10);
    } catch (err) {
      console.error('Trending data error:', err);
    }

    return res.render('search', {
      query: '',
      type: 'all',
      sort: 'recent',
      results: [],
      users: [],
      hashtags: [],
      trending: trendingPosts,
      trendingTags,
      suggestions,
      user: req.user
    });
  }

  // ============================================================
  // Has query: perform search based on type
  // ============================================================
  try {
    // Track search activity
    try {
      UserActivity.track(req.user.id, 'search', 'query', null, { query: q, type });
    } catch (err) { /* non-critical */ }

    let users = [];
    let results = [];       // posts
    let hashtags = [];

    // Build date filter clauses
    let dateClause = '';
    const dateParams = [];
    if (after) {
      dateClause += ' AND p.created_at >= ?';
      dateParams.push(after);
    }
    if (before) {
      dateClause += ' AND p.created_at <= ?';
      dateParams.push(before);
    }

    // Determine sort order
    const orderClause = sort === 'popular'
      ? 'ORDER BY p.likes_count DESC, p.created_at DESC'
      : 'ORDER BY p.created_at DESC';

    // ---- type=users or type=all ----
    if (type === 'users' || type === 'all') {
      users = User.search(q, req.user.id, 30);
    }

    // ---- type=posts or type=all ----
    if (type === 'posts' || type === 'all') {
      results = db.prepare(`
        SELECT p.*, u.username, u.display_name, u.avatar, u.is_verified,
               CASE WHEN l.id IS NOT NULL THEN 1 ELSE 0 END as is_liked
        FROM posts p
        JOIN users u ON u.id = p.user_id
        LEFT JOIN likes l ON l.target_id = p.id AND l.target_type = 'post' AND l.user_id = ?
        WHERE p.content LIKE ? AND p.type = 'post'
          ${dateClause}
        ${orderClause}
        LIMIT 30
      `).all(req.user.id, `%${q}%`, ...dateParams);
    }

    // ---- type=hashtags ----
    if (type === 'hashtags') {
      // Extract hashtags from query
      const tagPattern = /#(\S+)/g;
      let match;
      const tags = [];
      while ((match = tagPattern.exec(q)) !== null) {
        tags.push(match[1]);
      }

      // If no explicit hashtags found, treat the whole query as a tag
      if (tags.length === 0) {
        tags.push(q.replace(/^#/, ''));
      }

      // Search posts containing these hashtags
      const conditions = tags.map(() => 'p.content LIKE ?').join(' OR ');
      const tagParams = tags.map(t => `%#${t}%`);

      results = db.prepare(`
        SELECT p.*, u.username, u.display_name, u.avatar, u.is_verified,
               CASE WHEN l.id IS NOT NULL THEN 1 ELSE 0 END as is_liked
        FROM posts p
        JOIN users u ON u.id = p.user_id
        LEFT JOIN likes l ON l.target_id = p.id AND l.target_type = 'post' AND l.user_id = ?
        WHERE (${conditions}) AND p.type = 'post'
          ${dateClause}
        ${orderClause}
        LIMIT 30
      `).all(req.user.id, ...tagParams, ...dateParams);

      // Build hashtag objects for display
      hashtags = tags.map(tag => {
        const count = db.prepare(
          "SELECT COUNT(*) as cnt FROM posts WHERE content LIKE ? AND type = 'post'"
        ).get(`%#${tag}%`);
        return { tag: `#${tag}`, count: count?.cnt || 0 };
      });
    }

    res.render('search', {
      query: q,
      type,
      sort,
      results,
      users,
      hashtags,
      trending: [],
      trendingTags: [],
      suggestions: [],
      user: req.user
    });
  } catch (err) {
    console.error('Search error:', err);
    res.render('search', {
      query: q || '',
      type: type || 'all',
      sort: sort || 'recent',
      results: [],
      users: [],
      hashtags: [],
      trending: [],
      trendingTags: [],
      suggestions: [],
      error: 'حدث خطأ أثناء البحث',
      user: req.user
    });
  }
});

module.exports = router;