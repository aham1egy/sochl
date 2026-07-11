const express = require('express');
const router = express.Router();
const { Notification, FriendRequest, Message } = require('../models/Social');
const { Follow } = require('../models/Interaction');

// GET / - Notifications page with follow & friend requests
router.get('/', (req, res) => {
  if (!req.user) return res.redirect('/auth/login');

  try {
    const notifications = Notification.getUserNotifications(req.user.id, 50);
    const followRequests = Follow.getPendingRequests(req.user.id);
    const friendRequests = FriendRequest.getPending(req.user.id);
    const unreadCount = Notification.getUnreadCount(req.user.id);

    // Mark all as read when viewing the page
    Notification.markAsRead(req.user.id);

    res.render('notifications', {
      notifications,
      followRequests,
      friendRequests,
      unreadCount,
      user: req.user
    });
  } catch (err) {
    console.error('Get notifications error:', err);
    res.redirect('/');
  }
});

// POST /read - Mark all notifications as read
router.post('/read', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    Notification.markAsRead(req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Mark all read error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// POST /read/:id - Mark single notification as read
router.post('/read/:id', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    Notification.markOneAsRead(req.params.id, req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Mark one read error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

// GET /unread-count - Get unread notification & message counts
router.get('/unread-count', (req, res) => {
  if (!req.user) return res.json({ count: 0, messageCount: 0 });

  try {
    const count = Notification.getUnreadCount(req.user.id);
    const messageCount = Message.getUnreadCount(req.user.id);
    res.json({ count, messageCount });
  } catch (err) {
    console.error('Unread count error:', err);
    res.json({ count: 0, messageCount: 0 });
  }
});

// DELETE / - Delete all notifications
router.delete('/', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'غير مصرح' });

  try {
    Notification.deleteAll(req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Delete all notifications error:', err);
    res.status(500).json({ error: 'حدث خطأ' });
  }
});

module.exports = router;