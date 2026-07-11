const express = require('express');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const compression = require('compression');
const jwt = require('jsonwebtoken');

const { authMiddleware, optionalAuth, JWT_SECRET } = require('./middleware/auth');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });

global.wss = wss;

const onlineUsers = new Map();

wss.on('connection', (ws, req) => {
  let userId = null;
  try {
    const token = new URL(req.url, 'http://localhost').searchParams.get('token') ||
                  (req.headers.cookie || '').split('token=')[1]?.split(';')[0];
    if (token) {
      const decoded = jwt.verify(token, JWT_SECRET);
      userId = decoded.id;
      onlineUsers.set(userId, ws);
    }
  } catch {}

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data);
      // If it's a direct message, only send to the recipient
      if (msg.type === 'new_message' && msg.recipientId) {
        const recipientWs = onlineUsers.get(msg.recipientId);
        if (recipientWs && recipientWs.readyState === 1) {
          recipientWs.send(JSON.stringify({ ...msg, senderId: userId }));
        }
      } else {
        // Broadcast other message types
        wss.clients.forEach(client => {
          if (client !== ws && client.readyState === 1) {
            client.send(JSON.stringify({ ...msg, senderId: userId }));
          }
        });
      }
    } catch {}
  });

  ws.on('close', () => {
    if (userId) {
      onlineUsers.delete(userId);
      try {
        const db = require('./config/database');
        db.prepare("UPDATE users SET online_status = 0, last_seen = datetime('now') WHERE id = ?").run(userId);
      } catch {}
    }
  });
});

app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(compression());
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const postRoutes = require('./routes/posts');
const messageRoutes = require('./routes/messages');
const notificationRoutes = require('./routes/notifications');
const searchRoutes = require('./routes/search');

app.use('/auth', optionalAuth, authRoutes);
app.use(authMiddleware);

// Home
app.get('/', (req, res) => {
  try {
    const Post = require('./models/Post');
    const User = require('./models/User');
    const { FriendRequest } = require('./models/Social');
    const { Follow } = require('./models/Interaction');
    const db = require('./config/database');

    const posts = Post.getFeed(req.user.id, 30);
    const suggestions = User.getSuggestions(req.user.id, 5);
    const friendRequests = FriendRequest.getPending(req.user.id);
    const followRequests = Follow.getPendingRequests(req.user.id);
    const savedCount = db.prepare('SELECT COUNT(*) as c FROM saved_posts WHERE user_id = ?').get(req.user.id).c;

    res.render('home', {
      posts, suggestions, friendRequests, followRequests, savedCount, user: req.user
    });
  } catch (err) {
    console.error('Home error:', err);
    res.status(500).render('error', { message: 'حدث خطأ في تحميل الصفحة', user: req.user });
  }
});

// Explore
app.get('/explore', (req, res) => {
  try {
    const Post = require('./models/Post');
    const User = require('./models/User');
    const { ContentEngine } = require('./models/Analytics');

    const trending = Post.getTrending(20);
    const suggestions = User.getSuggestions(req.user.id, 10);
    let trendingTags = [];
    try { trendingTags = ContentEngine.getTrendingTags(20); } catch {}

    res.render('explore', { posts: trending, suggestions, trendingTags, user: req.user });
  } catch (err) {
    console.error('Explore error:', err);
    res.status(500).render('error', { message: 'حدث خطأ', user: req.user });
  }
});

// Friends
app.get('/friends', (req, res) => {
  try {
    const { FriendRequest } = require('./models/Social');
    const User = require('./models/User');
    const friends = FriendRequest.getFriends(req.user.id);
    const pending = FriendRequest.getPending(req.user.id);
    const sent = FriendRequest.getSent(req.user.id);
    const suggestions = User.getSuggestions(req.user.id, 10);
    res.render('friends', { friends, pendingRequests: pending, sentRequests: sent, suggestions, activeTab: 'all', user: req.user });
  } catch (err) {
    res.status(500).render('error', { message: 'حدث خطأ', user: req.user });
  }
});

// Settings - Profile tab
app.get('/settings', (req, res) => {
  const profile = require('./models/User').findById(req.user.id);
  const privacySettings = require('./models/User').getPrivacySettings(req.user.id);
  const blocked = require('./models/User').getBlockedUsers(req.user.id);
  res.render('settings', { profile, privacySettings, blocked, user: req.user, activeTab: 'profile' });
});

// Settings - Privacy tab
app.get('/settings/privacy', (req, res) => {
  const profile = require('./models/User').findById(req.user.id);
  const privacySettings = require('./models/User').getPrivacySettings(req.user.id);
  res.render('settings', { profile, privacySettings, blocked: [], user: req.user, activeTab: 'privacy' });
});

// Settings - Security tab
app.get('/settings/security', (req, res) => {
  const profile = require('./models/User').findById(req.user.id);
  const blocked = require('./models/User').getBlockedUsers(req.user.id);
  res.render('settings', { profile, privacySettings: null, blocked, user: req.user, activeTab: 'security' });
});

// POST /settings/profile - Update profile
app.post('/settings/profile', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');
  try {
    const { display_name, bio, website, location, birth_date, gender, is_private } = req.body;
    const User = require('./models/User');
    User.update(req.user.id, {
      display_name, bio, website, location, birth_date, gender,
      is_private: is_private ? 1 : 0
    });
    res.redirect('/settings');
  } catch (err) {
    console.error('Profile update error:', err);
    res.redirect('/settings');
  }
});

// POST /settings/privacy - Update privacy settings
app.post('/settings/privacy', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const { allow_mentions, allow_messages_from, show_online_status, show_activity } = req.body;
    const User = require('./models/User');
    User.updatePrivacySettings(req.user.id, {
      allow_mentions: allow_mentions !== undefined ? (allow_mentions ? 1 : 0) : undefined,
      allow_messages_from: allow_messages_from || undefined,
      show_online_status: show_online_status !== undefined ? (show_online_status ? 1 : 0) : undefined,
      show_activity: show_activity !== undefined ? (show_activity ? 1 : 0) : undefined
    });
    res.redirect('/settings/privacy');
  } catch (err) {
    console.error('Privacy update error:', err);
    res.redirect('/settings/privacy');
  }
});

// POST /settings/change-password - Change password
app.post('/settings/change-password', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');
  try {
    const { current_password, new_password, confirm_password } = req.body;
    const User = require('./models/User');
    const bcrypt = require('bcryptjs');
    const db = require('./config/database');
    const user = db.prepare('SELECT password FROM users WHERE id = ?').get(req.user.id);
    if (!user || !bcrypt.compareSync(current_password, user.password)) {
      return res.send('<script>alert("كلمة المرور الحالية غير صحيحة"); history.back();</script>');
    }
    if (new_password.length < 6) {
      return res.send('<script>alert("كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل"); history.back();</script>');
    }
    if (new_password !== confirm_password) {
      return res.send('<script>alert("كلمة المرور غير متطابقة"); history.back();</script>');
    }
    const hashed = bcrypt.hashSync(new_password, 12);
    db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashed, req.user.id);
    res.redirect('/settings/security');
  } catch (err) {
    console.error('Change password error:', err);
    res.redirect('/settings/security');
  }
});

// POST /notifications/clear - Clear all notifications (form action)
app.post('/notifications/clear', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');
  try {
    const { Notification } = require('./models/Social');
    Notification.deleteAll(req.user.id);
    res.redirect('/notifications');
  } catch (err) {
    res.redirect('/notifications');
  }
});

// Follow by username (form action from views)
app.post('/follow', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const User = require('./models/User');
    const { Follow } = require('./models/Interaction');
    const { Notification } = require('./models/Social');
    const targetUser = User.findByUsername(req.body.username);
    if (!targetUser) return res.status(404).json({ error: 'المستخدم غير موجود' });
    const result = Follow.sendRequest(req.user.id, targetUser.id);
    if (result.following && result.status === 'accepted') {
      Notification.create(targetUser.id, req.user.id, 'follow', targetUser.id, 'user', 'تابعك');
    }
    const referer = req.headers.referer || '/';
    res.redirect(referer);
  } catch (err) {
    console.error('Follow error:', err);
    res.redirect(req.headers.referer || '/');
  }
});

// Unfollow by username
app.post('/unfollow', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const User = require('./models/User');
    const { Follow } = require('./models/Interaction');
    const targetUser = User.findByUsername(req.body.username);
    if (!targetUser) return res.status(404).json({ error: 'المستخدم غير موجود' });
    Follow.sendRequest(req.user.id, targetUser.id); // toggle off
    res.redirect(req.headers.referer || '/');
  } catch (err) {
    res.redirect(req.headers.referer || '/');
  }
});

// Block by username
app.post('/block', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const User = require('./models/User');
    const { Follow } = require('./models/Interaction');
    const targetUser = User.findByUsername(req.body.username);
    if (!targetUser) return res.status(404).json({ error: 'المستخدم غير موجود' });
    Follow.blockUser(req.user.id, targetUser.id);
    res.redirect(req.headers.referer || '/');
  } catch (err) {
    res.redirect(req.headers.referer || '/');
  }
});

// Unblock by username
app.post('/unblock', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const User = require('./models/User');
    const { Follow } = require('./models/Interaction');
    const targetUser = User.findByUsername(req.body.username);
    if (!targetUser) return res.status(404).json({ error: 'المستخدم غير موجود' });
    Follow.unblockUser(req.user.id, targetUser.id);
    res.redirect(req.headers.referer || '/');
  } catch (err) {
    res.redirect(req.headers.referer || '/');
  }
});

// Accept follow request (form action from views)
app.post('/follow/accept', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const { Follow } = require('./models/Interaction');
    const { Notification } = require('./models/Social');
    const db = require('./config/database');
    // req.body.id is the follow record id
    const followRecord = db.prepare('SELECT follower_id FROM follows WHERE id = ? AND following_id = ? AND status = ?')
      .get(req.body.id, req.user.id, 'pending');
    if (followRecord) {
      Follow.acceptRequest(followRecord.follower_id, req.user.id);
      Notification.create(followRecord.follower_id, req.user.id, 'follow', followRecord.follower_id, 'user', 'قبل طلب المتابعة');
    }
    res.redirect(req.headers.referer || '/');
  } catch (err) {
    console.error('Accept follow error:', err);
    res.redirect(req.headers.referer || '/');
  }
});

// Reject follow request
app.post('/follow/reject', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const { Follow } = require('./models/Interaction');
    const db = require('./config/database');
    const followRecord = db.prepare('SELECT follower_id FROM follows WHERE id = ? AND following_id = ? AND status = ?')
      .get(req.body.id, req.user.id, 'pending');
    if (followRecord) {
      Follow.rejectRequest(followRecord.follower_id, req.user.id);
    }
    res.redirect(req.headers.referer || '/');
  } catch (err) {
    res.redirect(req.headers.referer || '/');
  }
});

// Friend request by username
app.post('/friends/request', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const User = require('./models/User');
    const { FriendRequest } = require('./models/Social');
    const { Notification } = require('./models/Social');
    const targetUser = User.findByUsername(req.body.username);
    if (!targetUser) return res.status(404).json({ error: 'المستخدم غير موجود' });
    const result = FriendRequest.send(req.user.id, targetUser.id, req.body.message || '');
    if (result.sent) {
      Notification.create(targetUser.id, req.user.id, 'friend_request', targetUser.id, 'user', 'أرسل لك طلب صداقة');
    }
    res.redirect(req.headers.referer || '/');
  } catch (err) {
    res.redirect(req.headers.referer || '/');
  }
});

// Accept friend request
app.post('/friends/accept', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const { FriendRequest } = require('./models/Social');
    const { Notification } = require('./models/Social');
    const db = require('./config/database');
    FriendRequest.accept(req.body.id, req.user.id);
    const fr = db.prepare('SELECT sender_id FROM friend_requests WHERE id = ?').get(req.body.id);
    if (fr) {
      Notification.create(fr.sender_id, req.user.id, 'friend_request', fr.sender_id, 'user', 'قبل طلب الصداقة');
    }
    res.redirect(req.headers.referer || '/');
  } catch (err) {
    res.redirect(req.headers.referer || '/');
  }
});

// Reject friend request
app.post('/friends/reject', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const { FriendRequest } = require('./models/Social');
    FriendRequest.reject(req.body.id, req.user.id);
    res.redirect(req.headers.referer || '/');
  } catch (err) {
    res.redirect(req.headers.referer || '/');
  }
});

// Cancel sent friend request
app.post('/friends/cancel', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const db = require('./config/database');
    db.prepare("DELETE FROM friend_requests WHERE id = ? AND sender_id = ? AND status = 'pending'")
      .run(req.body.id, req.user.id);
    res.redirect(req.headers.referer || '/');
  } catch (err) {
    res.redirect(req.headers.referer || '/');
  }
});

// Remove friend by username
app.post('/friends/remove', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const User = require('./models/User');
    const { FriendRequest } = require('./models/Social');
    const targetUser = User.findByUsername(req.body.username);
    if (!targetUser) return res.status(404).json({ error: 'المستخدم غير موجود' });
    FriendRequest.removeFriend(req.user.id, targetUser.id);
    res.redirect(req.headers.referer || '/');
  } catch (err) {
    res.redirect(req.headers.referer || '/');
  }
});

// Remove follower by username
app.post('/followers/remove', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });
  try {
    const User = require('./models/User');
    const { Follow } = require('./models/Interaction');
    const targetUser = User.findByUsername(req.body.username);
    if (!targetUser) return res.status(404).json({ error: 'المستخدم غير موجود' });
    Follow.removeFollower(targetUser.id, req.user.id);
    res.redirect(req.headers.referer || '/');
  } catch (err) {
    res.redirect(req.headers.referer || '/');
  }
});

// API endpoints
app.get('/api/notifications/count', (req, res) => {
  if (!req.user) return res.json({ count: 0, messageCount: 0 });
  const { Notification, Message } = require('./models/Social');
  const count = Notification.getUnreadCount(req.user.id);
  const msgCount = Message.getUnreadCount(req.user.id);
  res.json({ count, messageCount: msgCount });
});

app.get('/api/user/:username', (req, res) => {
  const user = require('./models/User').findByUsername(req.params.username);
  if (!user) return res.status(404).json({ error: 'غير موجود' });
  const stats = require('./models/User').getStats(user.id);
  res.json({ ...user, ...stats });
});

// Mounted routes (API routes using fetch/AJAX)
app.use('/posts', postRoutes);
app.use('/messages', messageRoutes);
app.use('/notifications', notificationRoutes);
app.use('/search', searchRoutes);
app.use('/', userRoutes);

// Error handlers
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).render('error', { message: 'حدث خطأ في الخادم', user: req.user });
});

app.use((req, res) => {
  res.status(404).render('error', { message: 'الصفحة غير موجودة', user: req.user });
});

const PORT = process.env.PORT || 3456;
server.listen(PORT, () => {
  console.log(`Nexus Social running on http://localhost:${PORT}`);
});

module.exports = { app, server };