const express = require('express');
const router = express.Router();
const User = require('../models/User');
const Post = require('../models/Post');
const { Follow } = require('../models/Interaction');
const { Notification, FriendRequest } = require('../models/Social');
const { UserActivity } = require('../models/Analytics');
const { upload, processImage } = require('../middleware/upload');
const path = require('path');
const db = require('../config/database');

// ============================================================
// CRITICAL: Static routes MUST be before /:username
// ============================================================

// GET /saved/posts - Saved posts
router.get('/saved/posts', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');
  const posts = Post.getSavedPosts(req.user.id);
  res.render('saved', { posts, user: req.user });
});

// GET /blocked - Blocked users
router.get('/blocked', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');
  const blockedUsers = User.getBlockedUsers(req.user.id);
  res.render('blocked', { users: blockedUsers, blockedUsers, user: req.user });
});

// GET /activity - User activity dashboard
router.get('/activity', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');
  const dashboard = UserActivity.getUserDashboard(req.user.id);
  res.render('activity', { dashboard, user: req.user });
});

// POST /avatar - Upload avatar
router.post('/avatar', upload.single('avatar'), async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  if (!req.file) return res.status(400).json({ error: 'لا يوجد ملف' });

  try {
    const filePath = await processImage(req.file.path, 400);
    const relativePath = '/uploads/avatars/' + path.basename(filePath);
    User.update(req.user.id, { avatar: relativePath });
    res.json({ avatar: relativePath });
  } catch (err) {
    console.error('Avatar upload error:', err);
    res.status(500).json({ error: 'حدث خطأ أثناء رفع الصورة' });
  }
});

// POST /cover - Upload cover photo
router.post('/cover', upload.single('cover'), async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  if (!req.file) return res.status(400).json({ error: 'لا يوجد ملف' });

  try {
    const filePath = await processImage(req.file.path, 1200);
    const relativePath = '/uploads/covers/' + path.basename(filePath);
    User.update(req.user.id, { cover_photo: relativePath });
    res.json({ cover: relativePath });
  } catch (err) {
    console.error('Cover upload error:', err);
    res.status(500).json({ error: 'حدث خطأ أثناء رفع الصورة' });
  }
});

// POST /privacy - Update privacy settings
router.post('/privacy', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const { allow_mentions, allow_messages_from, show_online_status, show_activity } = req.body;

    User.updatePrivacySettings(req.user.id, {
      allow_mentions: allow_mentions !== undefined ? (allow_mentions ? 1 : 0) : undefined,
      allow_messages_from: allow_messages_from || 'all',
      show_online_status: show_online_status !== undefined ? (show_online_status ? 1 : 0) : undefined,
      show_activity: show_activity !== undefined ? (show_activity ? 1 : 0) : undefined
    });

    res.json({ success: true });
  } catch (err) {
    console.error('Privacy update error:', err);
    res.status(500).json({ error: 'حدث خطأ أثناء تحديث الإعدادات' });
  }
});

// POST /delete-account - Delete account
router.post('/delete-account', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');

  try {
    const { confirm_username } = req.body;
    if (!confirm_username || confirm_username !== req.user.username) {
      return res.send('<script>alert("اسم المستخدم غير متطابق"); history.back();</script>');
    }
    User.deleteAccount(req.user.id);
    res.clearCookie('token');
    res.redirect('/auth/login');
  } catch (err) {
    console.error('Delete account error:', err);
    res.redirect('/' + req.user.username);
  }
});

// ============================================================
// Profile routes
// ============================================================

// GET /:username - View profile
router.get('/:username', (req, res) => {
  const profile = User.findByUsername(req.params.username);
  if (!profile) {
    return res.status(404).render('error', { message: 'المستخدم غير موجود', user: req.user });
  }

  const isSelf = req.user && req.user.id === profile.id;

  // Check blocks both ways
  let isBlocked = false;
  let isBlockedByTarget = false;
  if (req.user && !isSelf) {
    isBlocked = !!db.prepare('SELECT id FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
      .get(req.user.id, profile.id);
    isBlockedByTarget = !!db.prepare('SELECT id FROM blocks WHERE blocker_id = ? AND blocked_id = ?')
      .get(profile.id, req.user.id);
  }

  // If either party blocked, show limited info
  if (isBlockedByTarget && !isSelf) {
    return res.status(403).render('error', { message: 'لا يمكنك الوصول إلى هذا الملف الشخصي', user: req.user });
  }

  const isFollowing = req.user ? Follow.isFollowing(req.user.id, profile.id) : false;
  const isFriend = req.user ? FriendRequest.areFriends(req.user.id, profile.id) : false;
  const stats = User.getStats(profile.id);
  const mutuals = req.user && !isSelf ? User.getMutuals(req.user.id, profile.id) : [];

  // Check pending friend request: current user sent one TO the profile
  const pendingRequest = req.user ? !!db.prepare(
    "SELECT id FROM friend_requests WHERE sender_id = ? AND receiver_id = ? AND status = 'pending'"
  ).get(req.user.id, profile.id) : false;

  // Check sent request: profile sent one TO current user (incoming)
  const sentRequest = req.user ? !!db.prepare(
    "SELECT id FROM friend_requests WHERE sender_id = ? AND receiver_id = ? AND status = 'pending'"
  ).get(profile.id, req.user.id) : false;

  // Posts (respect privacy)
  let posts = [];
  if (!profile.is_private || isSelf || isFollowing) {
    posts = Post.getUserPosts(profile.id, req.user ? req.user.id : null);
  }

  res.render('profile', {
    profile,
    stats,
    posts,
    isSelf,
    isFollowing,
    isBlocked,
    mutuals,
    isFriend,
    pendingRequest,
    sentRequest,
    user: req.user
  });
});

// GET /:username/edit - Edit profile form
router.get('/:username/edit', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');
  if (req.user.username !== req.params.username) return res.redirect('/' + req.params.username);

  const profile = User.findById(req.user.id);
  const privacySettings = User.getPrivacySettings(req.user.id);
  res.render('settings', {
    profile,
    privacySettings,
    user: req.user,
    activeTab: 'profile'
  });
});

// POST /:username/edit - Update profile
router.post('/:username/edit', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');
  if (req.user.username !== req.params.username) return res.redirect('/' + req.params.username);

  try {
    const { display_name, bio, website, location, birth_date, gender, is_private } = req.body;
    User.update(req.user.id, {
      display_name,
      bio,
      website,
      location,
      birth_date,
      gender,
      is_private: is_private ? 1 : 0
    });
    res.redirect('/' + req.user.username);
  } catch (err) {
    console.error('Profile update error:', err);
    res.redirect('/' + req.user.username + '/edit');
  }
});

// ============================================================
// Follow routes
// ============================================================

// POST /:id/follow - Toggle follow
router.post('/:id/follow', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const result = Follow.sendRequest(req.user.id, req.params.id);
    if (result.following && result.status === 'accepted') {
      Notification.create(
        req.params.id,
        req.user.id,
        'follow',
        req.user.id,
        'user',
        'تابعك'
      );
    }
    res.json(result);
  } catch (err) {
    console.error('Follow error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /:id/accept-follow - Accept follow request
router.post('/:id/accept-follow', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    Follow.acceptRequest(req.params.id, req.user.id);
    Notification.create(
      req.params.id,
      req.user.id,
      'follow',
      req.user.id,
      'user',
      'قبل طلب المتابعة'
    );
    res.json({ success: true });
  } catch (err) {
    console.error('Accept follow error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /:id/reject-follow - Reject follow request
router.post('/:id/reject-follow', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    Follow.rejectRequest(req.params.id, req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Reject follow error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /:id/remove-follower - Remove someone who follows you
router.post('/:id/remove-follower', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    Follow.removeFollower(req.user.id, req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Remove follower error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// ============================================================
// Block routes
// ============================================================

// POST /:id/block - Block user
router.post('/:id/block', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    Follow.blockUser(req.user.id, req.params.id);
    res.json({ blocked: true });
  } catch (err) {
    console.error('Block error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /:id/unblock - Unblock user
router.post('/:id/unblock', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    Follow.unblockUser(req.user.id, req.params.id);
    res.json({ blocked: false });
  } catch (err) {
    console.error('Unblock error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// ============================================================
// Friend request routes
// ============================================================

// POST /:id/friend-request - Send friend request
router.post('/:id/friend-request', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    const result = FriendRequest.send(req.user.id, req.params.id, req.body.message || '');
    if (result.sent) {
      Notification.create(
        req.params.id,
        req.user.id,
        'friend_request',
        req.user.id,
        'user',
        'أرسل لك طلب صداقة'
      );
    }
    res.json(result);
  } catch (err) {
    console.error('Friend request error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /friend-request/:requestId/accept - Accept friend request
router.post('/friend-request/:requestId/accept', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    FriendRequest.accept(req.params.requestId, req.user.id);
    const fr = db.prepare('SELECT sender_id FROM friend_requests WHERE id = ?').get(req.params.requestId);
    if (fr) {
      Notification.create(
        fr.sender_id,
        req.user.id,
        'friend_request',
        req.user.id,
        'user',
        'قبل طلب الصداقة'
      );
    }
    res.json({ success: true });
  } catch (err) {
    console.error('Accept friend error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /friend-request/:requestId/reject - Reject friend request
router.post('/friend-request/:requestId/reject', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    FriendRequest.reject(req.params.requestId, req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Reject friend error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /:id/unfriend - Remove friend
router.post('/:id/unfriend', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    FriendRequest.removeFriend(req.user.id, req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Unfriend error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// ============================================================
// Followers / Following lists
// ============================================================

// GET /:username/followers - Followers list
router.get('/:username/followers', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');
  const profile = User.findByUsername(req.params.username);
  if (!profile) return res.status(404).render('error', { message: 'المستخدم غير موجود', user: req.user });

  const followers = User.getFollowers(profile.id, req.user.id);
  res.render('followers', { list: followers, profile, type: 'followers', user: req.user });
});

// GET /:username/following - Following list
router.get('/:username/following', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');
  const profile = User.findByUsername(req.params.username);
  if (!profile) return res.status(404).render('error', { message: 'المستخدم غير موجود', user: req.user });

  const following = User.getFollowing(profile.id, req.user.id);
  res.render('followers', { list: following, profile, type: 'following', user: req.user });
});

module.exports = router;