const express = require('express');
const router = express.Router();
const Post = require('../models/Post');
const User = require('../models/User');
const { Like, Comment } = require('../models/Interaction');
const { Notification } = require('../models/Social');
const { UserActivity } = require('../models/Analytics');
const { upload, processImage } = require('../middleware/upload');
const path = require('path');

// POST / - Create post
router.post('/', upload.single('image'), async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    let imageUrl = '';
    if (req.file) {
      const processedPath = await processImage(req.file.path, 1200);
      imageUrl = '/uploads/posts/' + path.basename(processedPath);
    }

    const { content, visibility } = req.body;
    if (!content?.trim() && !imageUrl) {
      return res.status(400).json({ error: 'المحتوى مطلوب' });
    }

    const post = Post.create({
      userId: req.user.id,
      content: (content || '').trim(),
      image: imageUrl,
      visibility: visibility || 'public'
    });

    // Check for mentions and respect allow_mentions privacy
    const mentions = (content || '').match(/@(\w+)/g);
    if (mentions) {
      const uniqueMentions = [...new Set(mentions.map(m => m.slice(1)))];
      uniqueMentions.forEach(username => {
        const mentionedUser = User.findByUsername(username);
        if (mentionedUser && mentionedUser.id !== req.user.id) {
          // Respect the user's allow_mentions privacy setting
          if (mentionedUser.allow_mentions === 0) return; // skip if mentions disabled
          Notification.create(
            mentionedUser.id,
            req.user.id,
            'mention',
            post.id,
            'post',
            `أشار إليك في منشور`
          );
        }
      });
    }

    const fullPost = Post.findById(post.id);
    fullPost.is_liked = 0;
    fullPost.is_saved = 0;

    res.json({ post: fullPost });
  } catch (err) {
    console.error('Create post error:', err);
    res.status(500).json({ error: 'حدث خطأ أثناء إنشاء المنشور' });
  }
});

// GET /:id - View single post
router.get('/:id', (req, res) => {
  const post = Post.findById(req.params.id);
  if (!post) {
    return res.status(404).render('error', { message: 'المنشور غير موجود', user: req.user });
  }

  // Increment views
  Post.incrementViews(req.params.id);

  // Track view activity
  if (req.user) {
    try {
      UserActivity.track(req.user.id, 'view', 'post', req.params.id);
    } catch (err) {
      console.error('Activity track error:', err);
    }
  }

  const isLiked = req.user ? Like.isLiked(req.user.id, req.params.id, 'post') : false;
  const comments = Comment.getByPost(req.params.id, req.user ? req.user.id : null);
  const isSaved = req.user ? !!require('../config/database')
    .prepare('SELECT id FROM saved_posts WHERE user_id = ? AND post_id = ?')
    .get(req.user.id, req.params.id) : false;

  res.render('post', {
    post: { ...post, is_liked: isLiked ? 1 : 0, is_saved: isSaved ? 1 : 0 },
    comments,
    user: req.user
  });
});

// POST /:id/like - Toggle like
router.post('/:id/like', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const result = Like.toggle(req.user.id, req.params.id, 'post');

    if (result.liked) {
      const post = Post.findById(req.params.id);
      if (post && post.user_id !== req.user.id) {
        Notification.create(post.user_id, req.user.id, 'like', req.params.id, 'post', 'أعجب بمنشورك');
      }
      // Track activity
      try {
        UserActivity.track(req.user.id, 'like', 'post', req.params.id);
      } catch (err) { /* non-critical */ }
    }

    const db = require('../config/database');
    const postData = db.prepare('SELECT likes_count FROM posts WHERE id = ?').get(req.params.id);
    res.json({ ...result, likes_count: postData ? postData.likes_count : 0 });
  } catch (err) {
    console.error('Like error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /:id/comment - Add comment
router.post('/:id/comment', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const content = req.body.content || '';
    if (!content.trim()) {
      return res.status(400).json({ error: 'التعليق مطلوب' });
    }

    const comment = Comment.create({
      postId: req.params.id,
      userId: req.user.id,
      content: content.trim()
    });

    // Notify post owner
    const post = Post.findById(req.params.id);
    if (post && post.user_id !== req.user.id) {
      Notification.create(post.user_id, req.user.id, 'comment', req.params.id, 'post', 'علق على منشورك');
    }

    // Track activity
    try {
      UserActivity.track(req.user.id, 'comment', 'post', req.params.id);
    } catch (err) { /* non-critical */ }

    res.json({ comment });
  } catch (err) {
    console.error('Comment error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /:id/comments - Alias for /:id/comment
router.post('/:id/comments', (req, res) => {
  // Redirect to the actual comment handler by rewriting the URL
  req.url = req.url.replace('/comments', '/comment');
  // Just handle it inline
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const content = req.body.content || '';
    if (!content.trim()) return res.status(400).json({ error: 'التعليق مطلوب' });
    const comment = Comment.create({ postId: req.params.id, userId: req.user.id, content: content.trim() });
    const post = Post.findById(req.params.id);
    if (post && post.user_id !== req.user.id) {
      Notification.create(post.user_id, req.user.id, 'comment', req.params.id, 'post', 'علق على منشورك');
    }
    try { UserActivity.track(req.user.id, 'comment', 'post', req.params.id); } catch {}
    res.redirect('/posts/' + req.params.id);
  } catch (err) {
    console.error('Comment error:', err);
    res.redirect('/posts/' + req.params.id);
  }
});

// POST /:id/edit - Edit post (owner only)
router.post('/:id/edit', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const post = Post.findById(req.params.id);
    if (!post) return res.status(404).json({ error: 'المنشور غير موجود' });
    if (post.user_id !== req.user.id) return res.status(403).json({ error: 'غير مصرح بتعديل هذا المنشور' });

    const { content, visibility } = req.body;
    const updates = {};
    if (content !== undefined) updates.content = content.trim();
    if (visibility !== undefined) updates.visibility = visibility;

    Post.update(req.params.id, updates);

    // Track activity
    try {
      UserActivity.track(req.user.id, 'edit', 'post', req.params.id);
    } catch (err) { /* non-critical */ }

    res.json({ success: true });
  } catch (err) {
    console.error('Edit post error:', err);
    res.status(500).json({ error: 'حدث خطأ أثناء التعديل' });
  }
});

// POST /:id/delete - Delete post (owner only)
router.post('/:id/delete', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const post = Post.findById(req.params.id);
    if (!post) return res.status(404).json({ error: 'المنشور غير موجود' });
    if (post.user_id !== req.user.id) return res.status(403).json({ error: 'غير مصرح بحذف هذا المنشور' });

    const success = Post.delete(req.params.id, req.user.id);
    res.json({ success });
  } catch (err) {
    console.error('Delete post error:', err);
    res.status(500).json({ error: 'حدث خطأ أثناء الحذف' });
  }
});

// POST /:id/pin - Toggle pin (owner only)
router.post('/:id/pin', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const post = Post.findById(req.params.id);
    if (!post) return res.status(404).json({ error: 'المنشور غير موجود' });
    if (post.user_id !== req.user.id) return res.status(403).json({ error: 'غير مصرح بتثبيت هذا المنشور' });

    const pinned = Post.togglePin(req.params.id, req.user.id);
    res.json({ pinned });
  } catch (err) {
    console.error('Pin error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /:id/save - Toggle save
router.post('/:id/save', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const db = require('../config/database');
    const { v4: uuidv4 } = require('uuid');
    const existing = db.prepare('SELECT id FROM saved_posts WHERE user_id = ? AND post_id = ?')
      .get(req.user.id, req.params.id);

    if (existing) {
      db.prepare('DELETE FROM saved_posts WHERE id = ?').run(existing.id);
      res.json({ saved: false });
    } else {
      db.prepare('INSERT INTO saved_posts (id, user_id, post_id) VALUES (?, ?, ?)')
        .run(uuidv4(), req.user.id, req.params.id);
      res.json({ saved: true });
    }
  } catch (err) {
    console.error('Save error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /:id/repost - Repost
router.post('/:id/repost', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const originalPost = Post.findById(req.params.id);
    if (!originalPost) return res.status(404).json({ error: 'المنشور غير موجود' });

    const post = Post.create({
      userId: req.user.id,
      content: '',
      type: 'repost',
      parentId: req.params.id
    });

    const db = require('../config/database');
    db.prepare('UPDATE posts SET reposts_count = reposts_count + 1 WHERE id = ?')
      .run(req.params.id);

    // Notify original author
    if (originalPost.user_id !== req.user.id) {
      Notification.create(
        originalPost.user_id,
        req.user.id,
        'repost',
        req.params.id,
        'post',
        'أعاد نشر منشورك'
      );
    }

    // Track activity
    try {
      UserActivity.track(req.user.id, 'repost', 'post', req.params.id);
    } catch (err) { /* non-critical */ }

    res.json({ success: true });
  } catch (err) {
    console.error('Repost error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /:id/delete - Delete comment (owner only)
router.post('/comment/:id/delete', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const db = require('../config/database');
    const comment = db.prepare('SELECT * FROM posts WHERE id = ? AND parent_id IS NOT NULL').get(req.params.id);
    if (!comment) return res.status(404).json({ error: 'التعليق غير موجود' });
    if (comment.user_id !== req.user.id) return res.status(403).json({ error: 'غير مصرح' });
    Comment.delete(req.params.id, req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Delete comment error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /comment/:id/like - Toggle comment like
router.post('/comment/:id/like', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const result = Like.toggle(req.user.id, req.params.id, 'comment');
    res.json(result);
  } catch (err) {
    console.error('Comment like error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

module.exports = router;