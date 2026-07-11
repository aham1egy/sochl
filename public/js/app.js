// ═══════════════════════════════════════════════════════════
// Nexus v4 — Premium Arabic Social Media App
// Client-side interactivity — Bug-fixed & Enhanced
// ═══════════════════════════════════════════════════════════

// ─── 0. Utilities ─────────────────────────────────────────
function formatTime(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr + 'Z');
  const now = new Date();
  const diff = Math.floor((now - date) / 1000);
  if (diff < 60) return 'الآن';
  if (diff < 3600) return `منذ ${Math.floor(diff / 60)} دقيقة`;
  if (diff < 86400) return `منذ ${Math.floor(diff / 3600)} ساعة`;
  if (diff < 604800) return `منذ ${Math.floor(diff / 86400)} يوم`;
  if (diff < 2592000) return `منذ ${Math.floor(diff / 604800)} أسبوع`;
  if (diff < 31536000) return `منذ ${Math.floor(diff / 2592000)} شهر`;
  return `منذ ${Math.floor(diff / 31536000)} سنة`;
}

// ─── 1. WebSocket Connection ───────────────────────────────
let ws = null;
let currentConversationId = null;
let wsReconnectAttempts = 0;
const MAX_RECONNECT = 10;

const connectWS = () => {
  if (wsReconnectAttempts >= MAX_RECONNECT) return;
  const token = document.cookie?.match(/token=([^;]+)/)?.[1];
  if (!token) return;
  try {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocol}//${location.host}/ws?token=${token}`);
    ws.onopen = () => {
      console.log('Nexus WS: connected');
      wsReconnectAttempts = 0;
    };
    ws.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        if (data.type === 'new_message' && currentConversationId && data.conversationId === currentConversationId) {
          appendMessage(data.message);
        }
        if (data.type === 'notification') {
          updateBadges();
        }
      } catch (err) { /* ignore malformed messages */ }
    };
    ws.onclose = () => {
      wsReconnectAttempts++;
      const delay = Math.min(1000 * Math.pow(1.5, wsReconnectAttempts), 30000);
      setTimeout(connectWS, delay);
    };
    ws.onerror = () => { /* handled by onclose */ };
  } catch (err) { /* ignore */ }
};
connectWS();

// ─── 2. Notification Badges ────────────────────────────────
const updateBadges = async () => {
  try {
    const res = await fetch('/api/notifications/count');
    if (!res.ok) return;
    const d = await res.json();
    const setBadge = (id, count) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (count > 0) {
        el.textContent = count > 99 ? '99+' : count;
        el.style.display = 'flex';
      } else {
        el.style.display = 'none';
      }
    };
    setBadge('notifBadge', d.count);
    setBadge('msgBadge', d.messageCount);
    setBadge('mobileMsgBadge', d.messageCount);
    setBadge('mobileNotifBadge', d.count);
  } catch (err) { /* ignore */ }
};

setInterval(updateBadges, 30000);
setTimeout(updateBadges, 1500);

// ─── 3. Time Formatting on Page Load ─────────────────────
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-time]').forEach(el => {
    el.textContent = formatTime(el.dataset.time);
  });
  // Scroll chat to bottom
  const chatMessages = document.getElementById('chatMessages');
  if (chatMessages) chatMessages.scrollTop = chatMessages.scrollHeight;
});

// ─── 4. Post Interactions ──────────────────────────────────

// Toggle Like
async function toggleLike(postId, btn) {
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  try {
    const res = await fetch(`/posts/${postId}/like`, { method: 'POST' });
    const data = await res.json();
    const svg = btn.querySelector('svg');
    const span = btn.querySelector('span');
    if (data.liked) {
      btn.classList.add('active');
      if (svg) svg.setAttribute('fill', 'currentColor');
    } else {
      btn.classList.remove('active');
      if (svg) svg.setAttribute('fill', 'none');
    }
    if (span && data.likes_count !== undefined) span.textContent = data.likes_count;
  } catch (err) { console.error('Like error:', err); }
  btn.disabled = false;
}

// Toggle Save
async function toggleSave(postId, btn) {
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  try {
    const res = await fetch(`/posts/${postId}/save`, { method: 'POST' });
    const data = await res.json();
    const svg = btn.querySelector('svg');
    if (data.saved) {
      btn.classList.add('active');
      if (svg) svg.setAttribute('fill', 'currentColor');
    } else {
      btn.classList.remove('active');
      if (svg) svg.setAttribute('fill', 'none');
    }
  } catch (err) { console.error('Save error:', err); }
  btn.disabled = false;
}

// Repost
async function repostPost(postId, btn) {
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  try {
    const res = await fetch(`/posts/${postId}/repost`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      btn.classList.add('active');
      const span = btn.querySelector('span');
      if (span) span.textContent = (parseInt(span.textContent) || 0) + 1;
      // Brief visual feedback
      btn.style.transform = 'scale(1.2)';
      setTimeout(() => { btn.style.transform = ''; }, 200);
    }
  } catch (err) { console.error('Repost error:', err); }
  btn.disabled = false;
}

// Toggle Pin
async function togglePin(postId, isPinned) {
  try {
    const res = await fetch(`/posts/${postId}/pin`, { method: 'POST' });
    const data = await res.json();
    if (data.pinned !== undefined) location.reload();
  } catch (err) { console.error('Pin error:', err); }
}

// Delete Post
async function deletePost(postId) {
  if (!confirm('هل أنت متأكد من حذف هذا المنشور؟')) return;
  try {
    const res = await fetch(`/posts/${postId}/delete`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      const card = document.querySelector(`[data-post-id="${postId}"]`);
      if (card) {
        card.style.transition = 'all 0.3s ease';
        card.style.opacity = '0';
        card.style.transform = 'scale(0.95)';
        setTimeout(() => card.remove(), 300);
      } else {
        location.reload();
      }
    }
  } catch (err) { console.error('Delete error:', err); }
}

// Edit Post
async function editPost(postId) {
  const card = document.querySelector(`[data-post-id="${postId}"]`);
  if (!card) return;
  const contentEl = card.querySelector('.post-content');
  if (!contentEl) return;
  const currentContent = contentEl.innerText.trim();
  const newContent = prompt('عدّل المنشور:', currentContent);
  if (newContent === null || newContent.trim() === '' || newContent.trim() === currentContent) return;
  try {
    const res = await fetch(`/posts/${postId}/edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: newContent.trim() })
    });
    const data = await res.json();
    if (data.success) location.reload();
  } catch (err) { console.error('Edit error:', err); }
}

// Change Visibility
async function changeVisibility(postId) {
  const visibility = prompt('اختر الرؤية:\n1 - عام (public)\n2 - متابعين (followers)\n3 - خاص (private)\nأدخل الرقم:');
  if (!visibility) return;
  const map = { '1': 'public', '2': 'followers', '3': 'private' };
  const vis = map[visibility.trim()];
  if (!vis) { alert('خيار غير صالح'); return; }
  try {
    const res = await fetch(`/posts/${postId}/edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visibility: vis })
    });
    const data = await res.json();
    if (data.success) location.reload();
  } catch (err) { console.error('Visibility error:', err); }
}

// ─── 5. Comment Interactions ──────────────────────────────

async function toggleCommentLike(commentId, btn) {
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  try {
    const res = await fetch(`/posts/comment/${commentId}/like`, { method: 'POST' });
    const data = await res.json();
    const svg = btn.querySelector('svg');
    const span = btn.querySelector('span');
    if (data.liked) {
      btn.classList.add('active');
      if (svg) svg.setAttribute('fill', 'currentColor');
      if (span) span.textContent = (parseInt(span.textContent || 0) + 1);
    } else {
      btn.classList.remove('active');
      if (svg) svg.setAttribute('fill', 'none');
      if (span) span.textContent = Math.max(0, (parseInt(span.textContent || 1) - 1));
    }
  } catch (err) { console.error('Comment like error:', err); }
  btn.disabled = false;
}

async function deleteComment(commentId) {
  if (!confirm('حذف هذا التعليق؟')) return;
  try {
    const res = await fetch(`/posts/${commentId}/delete`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      const el = document.querySelector(`[data-comment-id="${commentId}"]`);
      if (el) {
        el.style.transition = 'all 0.3s ease';
        el.style.opacity = '0';
        el.style.transform = 'translateX(20px)';
        setTimeout(() => el.remove(), 300);
      }
    }
  } catch (err) { console.error('Delete comment error:', err); }
}

// ─── 6. Post Menu ──────────────────────────────────────────
function togglePostMenu(btn) {
  const dropdown = btn.nextElementSibling;
  document.querySelectorAll('.post-menu-dropdown').forEach(d => {
    if (d !== dropdown) d.style.display = 'none';
  });
  dropdown.style.display = dropdown.style.display === 'none' ? 'block' : 'none';
}

// ─── 7. Profile Dropdown ───────────────────────────────────
document.getElementById('profileMenu')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const dd = document.getElementById('profileDropdown');
  if (dd) dd.style.display = dd.style.display === 'none' ? 'block' : 'none';
});

// ─── 8. Close Menus on Outside Click ───────────────────────
document.addEventListener('click', (e) => {
  if (!e.target.closest('.post-menu')) {
    document.querySelectorAll('.post-menu-dropdown').forEach(d => d.style.display = 'none');
  }
  if (!e.target.closest('.nav-profile') && !e.target.closest('.profile-dropdown')) {
    const dd = document.getElementById('profileDropdown');
    if (dd) dd.style.display = 'none';
  }
  if (!e.target.closest('.profile-more-menu') && !e.target.closest('.more-dropdown')) {
    document.querySelectorAll('.more-dropdown').forEach(d => d.style.display = 'none');
  }
});

// ─── 9. Profile More Menu ──────────────────────────────────
function toggleProfileMore(btn) {
  const dropdown = btn.nextElementSibling;
  dropdown.style.display = dropdown.style.display === 'none' ? 'block' : 'none';
}

// ─── 10. Search ────────────────────────────────────────────
const navSearch = document.getElementById('navSearch');
const searchDropdown = document.getElementById('searchDropdown');

if (navSearch) {
  let searchTimeout;
  navSearch.addEventListener('input', () => {
    clearTimeout(searchTimeout);
    const q = navSearch.value.trim();
    if (q.length < 2) { searchDropdown.style.display = 'none'; return; }
    searchTimeout = setTimeout(async () => {
      try {
        const res = await fetch(`/search?q=${encodeURIComponent(q)}&type=all`);
        const text = await res.text();
        const parser = new DOMParser();
        const doc = parser.parseFromString(text, 'text/html');
        const items = [];
        doc.querySelectorAll('.search-result-user').forEach(el => {
          const name = el.querySelector('a strong')?.textContent || '';
          const username = el.querySelector('a + span, .result-user-info span')?.textContent || '';
          const avatar = el.querySelector('img')?.src || '/images/default-avatar.svg';
          items.push({ name, username, avatar });
        });
        if (items.length === 0) { searchDropdown.style.display = 'none'; return; }
        let html = '<div class="search-dropdown-section"><div class="search-dropdown-title">الأشخاص</div>';
        items.slice(0, 5).forEach(u => {
          const safeName = u.name.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
          const safeUsername = u.username.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
          html += `<a href="/${safeUsername.replace('@','')}" class="search-dropdown-item">
            <img src="${u.avatar}" alt="" loading="lazy">
            <div><strong>${safeName}</strong><span>${safeUsername}</span></div>
          </a>`;
        });
        html += '</div>';
        searchDropdown.innerHTML = html;
        searchDropdown.style.display = 'block';
      } catch (err) { /* ignore */ }
    }, 300);
  });
  navSearch.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (navSearch.value.trim()) window.location.href = '/search?q=' + encodeURIComponent(navSearch.value.trim());
    }
  });
}

// Close search dropdown on outside click
document.addEventListener('click', (e) => {
  if (!e.target.closest('.nav-search-container')) {
    if (searchDropdown) searchDropdown.style.display = 'none';
  }
});

// ─── 11. Messages ─────────────────────────────────────────
function showConversations() {
  const chatPanel = document.querySelector('.chat-panel');
  if (chatPanel) chatPanel.classList.remove('active');
}

function appendMessage(msg) {
  const container = document.getElementById('chatMessages');
  if (!container) return;
  const isSent = msg.sender_id === document.body.dataset.userId;
  const div = document.createElement('div');
  div.className = `message ${isSent ? 'sent' : 'received'}`;
  div.dataset.messageId = msg.id;
  const content = (msg.content || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
  div.innerHTML = `
    <div class="message-bubble">
      ${msg.message_type === 'image' ? `<img src="${msg.content}" class="message-image" alt="" loading="lazy">` :
        msg.message_type === 'file' ? `<a href="${msg.file_url || msg.content}" class="message-file" download>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          ملف مرفق</a>` :
        `<p>${content}</p>`}
      <span class="message-time">${formatTime(msg.created_at)}</span>
    </div>
    ${isSent ? `<button class="message-delete-btn" onclick="deleteMessage('${msg.id}')" title="حذف">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
    </button>` : ''}
  `;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

// Message form handler (for messages page inline script)
const messageForm = document.getElementById('messageForm');
if (messageForm) {
  const convIdEl = messageForm.dataset.conversationId;
  if (convIdEl) currentConversationId = convIdEl;

  messageForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('messageInput');
    const content = input.value.trim();
    if (!content || !currentConversationId) return;
    try {
      const res = await fetch(`/messages/${currentConversationId}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content })
      });
      const msg = await res.json();
      if (msg.id) {
        appendMessage(msg);
        input.value = '';
        input.style.height = 'auto';
      }
    } catch (err) { console.error('Send error:', err); }
  });

  // Auto-resize textarea
  const msgInput = document.getElementById('messageInput');
  if (msgInput) {
    msgInput.addEventListener('input', () => {
      msgInput.style.height = 'auto';
      msgInput.style.height = Math.min(msgInput.scrollHeight, 120) + 'px';
    });
    msgInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        messageForm.dispatchEvent(new Event('submit'));
      }
    });
  }
}

// Delete message
async function deleteMessage(messageId) {
  if (!confirm('حذف هذه الرسالة؟')) return;
  try {
    const res = await fetch(`/messages/message/${messageId}/delete`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      const el = document.querySelector(`[data-message-id="${messageId}"]`);
      if (el) {
        const bubble = el.querySelector('.message-bubble p');
        if (bubble) bubble.textContent = 'تم حذف الرسالة';
        const delBtn = el.querySelector('.message-delete-btn');
        if (delBtn) delBtn.remove();
      }
    }
  } catch (err) { console.error('Delete message error:', err); }
}

// ─── 12. File Upload ──────────────────────────────────────
async function uploadAvatar(input) {
  const file = input.files[0];
  if (!file) return;
  const formData = new FormData();
  formData.append('avatar', file);
  try {
    const res = await fetch('/avatar', { method: 'POST', body: formData });
    const data = await res.json();
    if (data.avatar) {
      document.querySelectorAll('img').forEach(img => {
        const src = img.getAttribute('src');
        if (src && (src.includes('/uploads/avatars/') || src.includes('default-avatar'))) {
          img.src = data.avatar + '?t=' + Date.now();
        }
      });
    }
  } catch (err) { console.error('Upload avatar error:', err); }
}

async function uploadCover(input) {
  const file = input.files[0];
  if (!file) return;
  const formData = new FormData();
  formData.append('cover', file);
  try {
    const res = await fetch('/cover', { method: 'POST', body: formData });
    const data = await res.json();
    if (data.cover) location.reload();
  } catch (err) { console.error('Upload cover error:', err); }
}

// ─── 13. Image Preview for Post Creation ───────────────────
const postImageInput = document.getElementById('postImage');
const imagePreview = document.getElementById('imagePreview');
const previewImg = document.getElementById('previewImg');
const removeImageBtn = document.getElementById('removeImage');

if (postImageInput && imagePreview && previewImg) {
  postImageInput.addEventListener('change', () => {
    const file = postImageInput.files[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        previewImg.src = e.target.result;
        imagePreview.style.display = 'block';
      };
      reader.readAsDataURL(file);
    }
  });
}

if (removeImageBtn) {
  removeImageBtn.addEventListener('click', () => {
    imagePreview.style.display = 'none';
    previewImg.src = '';
    postImageInput.value = '';
  });
}

// Create post form (AJAX)
const createPostForm = document.getElementById('createPostForm');
if (createPostForm) {
  createPostForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const formData = new FormData(createPostForm);
    const submitBtn = createPostForm.querySelector('button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'جارٍ النشر...';
    }
    try {
      const res = await fetch('/posts', { method: 'POST', body: formData });
      const data = await res.json();
      if (data.post && data.post.id) {
        location.reload();
      }
    } catch (err) {
      console.error('Create post error:', err);
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'نشر';
      }
    }
  });
}

// ─── 14. Friends Tab Switching ──────────────────────────────
function switchFriendsTab(tab) {
  document.querySelectorAll('.friends-tab').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.friends-tab-content').forEach(c => {
    c.style.display = 'none';
    c.classList.remove('active');
  });
  document.querySelectorAll('.friends-tab').forEach(btn => {
    if (btn.textContent.includes(
      tab === 'all' ? 'جميع' : tab === 'pending' ? 'واردة' : tab === 'sent' ? 'مُرسلة' : 'مقترحات'
    )) {
      btn.classList.add('active');
    }
  });
  const tabEl = document.getElementById('tab-' + tab);
  if (tabEl) {
    tabEl.style.display = 'block';
    tabEl.classList.add('active');
  }
}

// ─── 15. Settings ──────────────────────────────────────────
function confirmDeleteAccount() {
  const el = document.getElementById('deleteConfirm');
  if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
}

function previewSettingsAvatar(input) {
  if (input.files && input.files[0]) {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = document.getElementById('settingsAvatar');
      if (img) img.src = e.target.result;
    };
    reader.readAsDataURL(input.files[0]);
  }
}

// Settings avatar: upload via separate endpoint
function uploadSettingsAvatar(input) {
  const file = input.files[0];
  if (!file) return;
  const formData = new FormData();
  formData.append('avatar', file);
  fetch('/avatar', { method: 'POST', body: formData })
    .then(res => res.json())
    .then(data => {
      if (data.avatar) {
        document.querySelectorAll('img').forEach(img => {
          const src = img.getAttribute('src');
          if (src && (src.includes('/uploads/avatars/') || src.includes('default-avatar'))) {
            img.src = data.avatar + '?t=' + Date.now();
          }
        });
      }
    })
    .catch(err => console.error('Settings avatar upload error:', err));
}

// ─── 16. Keyboard Shortcuts ────────────────────────────────
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
    e.preventDefault();
    document.getElementById('navSearch')?.focus();
  }
  // Escape closes dropdowns
  if (e.key === 'Escape') {
    document.querySelectorAll('.post-menu-dropdown').forEach(d => d.style.display = 'none');
    const dd = document.getElementById('profileDropdown');
    if (dd) dd.style.display = 'none';
    if (searchDropdown) searchDropdown.style.display = 'none';
  }
});

// ─── 17. Mobile Nav Active State ────────────────────────────
document.querySelectorAll('.mobile-nav-item').forEach(item => {
  const href = item.getAttribute('href');
  if (href && location.pathname === href) {
    item.classList.add('active');
  }
});