// 1. Helpers: JSON requests, HTML escaping, user normalization, ownership checks
function sendJSON(url, method, data = null) {
  const options = {
    method,
    credentials: 'same-origin'
  };

  if (data !== null && method !== 'DELETE') {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }

  return fetch(url, options).then(res =>
    res.text().then(text => {
      let body = {};
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = { error: text };
        }
      }
      return { ok: res.ok, status: res.status, body };
    })
  );
}

function escapeHTML(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeUser(payload) {
  if (!payload) return null;
  const candidate = payload.user !== undefined ? payload.user : payload;
  if (!candidate || typeof candidate !== 'object') return null;
  const id = candidate.id ?? candidate.user_id ?? candidate.userId;
  const username = candidate.username ?? candidate.name;
  if (!username && id === undefined) return null;
  return { ...candidate, id, username };
}

function isOwner(item) {
  if (!currentUser || !item) return false;

  const myId = currentUser.id ?? currentUser.user_id ?? currentUser.userId;
  const itemUserId = item.user_id ?? item.userId ?? item.author_id;
  if (myId !== undefined && myId !== null && itemUserId !== undefined && itemUserId !== null) {
    return String(myId) === String(itemUserId);
  }

  const myName = String(currentUser.username || '').trim().toLowerCase();
  const authorName = String(item.username ?? item.author ?? '').trim().toLowerCase();
  return Boolean(myName && authorName && myName === authorName);
}

function showInlineError(elementId, messages) {
  const box = document.getElementById(elementId);
  if (!box) return;

  const list = Array.isArray(messages) ? messages.filter(Boolean) : (messages ? [messages] : []);
  if (!list.length) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }

  box.innerHTML = list.map(msg => escapeHTML(msg)).join('<br>');
  box.style.display = 'block';
}

function showAuthError(messages) {
  showInlineError('auth-error', messages);
}

function showSaveViewError(messages) {
  showInlineError('save-view-error', messages);
}

function getViewFilterKey(view) {
  const days = String(view && view.days ? view.days : '30').trim();
  const category = String(view && view.category ? view.category : '').trim().toLowerCase();
  const area = String(view && view.area ? view.area : '').trim();
  return `${days}|${category}|${area}`;
}

function findDuplicateView(candidateView, list = savedViews) {
  const targetKey = getViewFilterKey(candidateView);
  return list.find(existing => getViewFilterKey(existing) === targetKey) || null;
}

// 2. Initialize Leaflet 1.9.4 map with Canvas rendering & anti-jitter flight helpers
const SF_COORDS = [37.7749, -122.4194];
const SF_DEFAULT_ZOOM = 12;
const FLY_OPTIONS = {
  animate: true,
  duration: 1.0,
  easeLinearity: 0.25
};

const map = L.map('map', {
  preferCanvas: true,
  zoomAnimation: true,
  fadeAnimation: true
}).setView(SF_COORDS, SF_DEFAULT_ZOOM);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors',
  keepBuffer: 4,
  updateWhenIdle: false
}).addTo(map);

const markersLayer = L.layerGroup().addTo(map);
let savedViews = [];
let currentUser = null;
let incidentsRequestId = 0;

function smoothFlyTo(lat, lng, zoom = 14) {
  const targetLat = Number(lat);
  const targetLng = Number(lng);
  const targetZoom = Number(zoom);
  if (!Number.isFinite(targetLat) || !Number.isFinite(targetLng)) return;

  const currentZoom = map.getZoom();
  const finalZoom = Number.isFinite(targetZoom) ? targetZoom : 14;
  const zoomDelta = Math.abs(finalZoom - currentZoom);
  const pixelDist = map
    .project(map.getCenter(), finalZoom)
    .distanceTo(map.project([targetLat, targetLng], finalZoom));

  // Already at this region and zoom: skip animation completely to prevent jitter
  if (zoomDelta < 0.05 && pixelDist < 4) return;

  map.stop();

  // Short same-zoom adjustment: slide smoothly without a zoom-out arc
  if (zoomDelta < 0.05 && pixelDist < 150) {
    map.panTo([targetLat, targetLng], { animate: true, duration: 0.4 });
    return;
  }

  map.flyTo([targetLat, targetLng], finalZoom, FLY_OPTIONS);
}

function smoothFlyToBounds(incidents, maxZoom = 14) {
  if (!incidents.length) return;

  if (incidents.length === 1) {
    smoothFlyTo(incidents[0].lat, incidents[0].lng, maxZoom);
    return;
  }

  const bounds = L.latLngBounds(incidents.map(item => [Number(item.lat), Number(item.lng)]));
  if (!bounds.isValid()) return;

  const center = bounds.getCenter();
  if (bounds.getNorthEast().equals(bounds.getSouthWest())) {
    smoothFlyTo(center.lat, center.lng, maxZoom);
    return;
  }

  const fitZoom = Math.min(map.getBoundsZoom(bounds, false, L.point(80, 80)), maxZoom);
  smoothFlyTo(center.lat, center.lng, fitZoom);
}

function getSelectedAreaTarget() {
  const select = document.getElementById('area-filter');
  const opt = select.selectedOptions[0];
  if (opt && opt.dataset.lat !== undefined && opt.dataset.lng !== undefined) {
    const lat = Number(opt.dataset.lat);
    const lng = Number(opt.dataset.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      return { lat, lng, zoom: 14 };
    }
  }
  return { lat: SF_COORDS[0], lng: SF_COORDS[1], zoom: SF_DEFAULT_ZOOM };
}

// 3. Populate dropdowns
function loadCategories() {
  return fetch('/api/categories', { cache: 'no-store' })
    .then(res => (res.ok ? res.json() : []))
    .then(categories => {
      const select = document.getElementById('category-filter');
      categories.forEach(cat => {
        const opt = document.createElement('option');
        opt.value = cat;
        opt.textContent = cat;
        select.appendChild(opt);
      });
    });
}

function loadAreas(keepSelectedId = null) {
  return fetch('/api/areas', { cache: 'no-store' })
    .then(res => (res.ok ? res.json() : []))
    .then(areas => {
      const select = document.getElementById('area-filter');
      select.innerHTML = '<option value="">All Neighborhoods</option>';
      areas.forEach(area => {
        const opt = document.createElement('option');
        opt.value = area.id;
        const postBadge = area.posts > 0 ? ` · ${area.posts} post${area.posts > 1 ? 's' : ''}` : '';
        opt.textContent = `${area.name} (${area.incidents}${postBadge})`;
        opt.dataset.name = area.name;
        if (area.lat !== null && area.lat !== undefined && area.lng !== null && area.lng !== undefined) {
          opt.dataset.lat = area.lat;
          opt.dataset.lng = area.lng;
        }
        select.appendChild(opt);
      });
      if (keepSelectedId) select.value = keepSelectedId;
    });
}

// 4. Plot SFPD incidents matching days, category, and neighborhood
function loadIncidents({ fitToResults = false } = {}) {
  const requestId = ++incidentsRequestId;
  const days = document.getElementById('days-filter').value;
  const category = document.getElementById('category-filter').value;
  const area = document.getElementById('area-filter').value;
  const countLabel = document.getElementById('incident-count');

  const params = new URLSearchParams({ days });
  if (category) params.append('category', category);
  if (area) params.append('area', area);

  fetch(`/api/incidents?${params.toString()}`, { cache: 'no-store' })
    .then(res => (res.ok ? res.json() : []))
    .then(incidents => {
      // Discard outdated responses if the user switched filters/views again
      if (requestId !== incidentsRequestId) return;

      markersLayer.clearLayers();
      const validIncidents = Array.isArray(incidents)
        ? incidents.filter(item => Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lng)))
        : [];

      validIncidents.forEach(item => {
        const marker = L.circleMarker([Number(item.lat), Number(item.lng)], {
          radius: 6,
          color: '#dc2626',
          fillColor: '#ef4444',
          fillOpacity: 0.75
        }).bindPopup(`
          <strong>${escapeHTML(item.category)}</strong><br>
          ${escapeHTML(item.description)}<br>
          <small>${escapeHTML(item.area)} • ${new Date(item.occurred_at).toLocaleDateString()}</small>
        `);
        markersLayer.addLayer(marker);
      });

      if (countLabel) {
        if (!validIncidents.length) {
          countLabel.textContent = 'No incidents match the current filters.';
        } else if (validIncidents.length >= 3000) {
          countLabel.textContent = 'Showing the 3,000 most recent matching incidents.';
        } else {
          const n = validIncidents.length;
          countLabel.textContent = `Showing ${n.toLocaleString()} incident${n === 1 ? '' : 's'}.`;
        }
      }

      if (fitToResults) {
        if (!area && !category) {
          smoothFlyTo(SF_COORDS[0], SF_COORDS[1], SF_DEFAULT_ZOOM);
        } else if (validIncidents.length > 0) {
          smoothFlyToBounds(validIncidents, area ? 15 : 13);
        } else {
          const fallback = getSelectedAreaTarget();
          smoothFlyTo(fallback.lat, fallback.lng, fallback.zoom);
        }
      }
    });
}

// 5. Auth, Field Validation & Multi-View Saved Maps Dashboard
function validateAuthInputs(username, password) {
  const errors = [];

  if (!username) {
    errors.push('Missing username. Please enter a username (3-20 characters).');
  } else if (username.length < 3) {
    errors.push(`Username is too short (${username.length}/3 minimum characters).`);
  } else if (username.length > 20) {
    errors.push(`Username is too long (${username.length}/20 maximum characters).`);
  } else if (!/^[A-Za-z0-9_]+$/.test(username)) {
    errors.push('Username can only contain letters, numbers, and underscores.');
  }

  if (!password) {
    errors.push('Missing password. Please enter a password (at least 8 characters).');
  } else if (password.length < 8) {
    errors.push(`Password is too short (${password.length}/8 minimum characters).`);
  } else if (password.length > 72) {
    errors.push(`Password is too long (${password.length}/72 maximum characters).`);
  }

  return errors;
}

function setAuthButtonsDisabled(disabled) {
  const loginBtn = document.getElementById('login-btn');
  const signupBtn = document.getElementById('signup-btn');
  if (loginBtn) loginBtn.disabled = disabled;
  if (signupBtn) signupBtn.disabled = disabled;
}

function updateAuthUI(payload) {
  showAuthError(null);
  showSaveViewError(null);
  const user = normalizeUser(payload);
  const loggedOut = document.getElementById('logged-out-view');
  const loggedIn = document.getElementById('logged-in-view');
  const savedSection = document.getElementById('saved-views-section');
  const saveHint = document.getElementById('save-login-hint');
  const postForm = document.getElementById('post-form');
  const forumLoginHint = document.getElementById('forum-login-hint');

  if (user) {
    currentUser = user;
    loggedOut.style.display = 'none';
    loggedIn.style.display = 'block';
    savedSection.style.display = 'block';
    saveHint.style.display = 'none';
    postForm.style.display = 'block';
    forumLoginHint.style.display = 'none';
    document.getElementById('current-user-label').textContent = user.username || '';
    loadSavedPreferences();
  } else {
    currentUser = null;
    loggedOut.style.display = 'block';
    loggedIn.style.display = 'none';
    savedSection.style.display = 'none';
    saveHint.style.display = 'block';
    postForm.style.display = 'none';
    forumLoginHint.style.display = 'block';
    savedViews = [];
  }

  const activeArea = document.getElementById('area-filter').value;
  if (activeArea) loadForumPosts(activeArea);
}

function handleAuth(endpoint) {
  const username = document.getElementById('auth-username').value.trim();
  const password = document.getElementById('auth-password').value;

  const errors = validateAuthInputs(username, password);
  if (errors.length) {
    showAuthError(errors);
    return;
  }

  showAuthError(null);
  setAuthButtonsDisabled(true);

  sendJSON(endpoint, 'POST', { username, password })
    .then(res => {
      if (!res.ok) {
        const serverMessages = Array.isArray(res.body.errors) && res.body.errors.length
          ? res.body.errors
          : (res.body.error || 'Authentication failed.');
        showAuthError(serverMessages);
        return;
      }
      document.getElementById('auth-password').value = '';
      updateAuthUI(res.body);
    })
    .catch(() => {
      showAuthError('Unable to reach the server. Please try again.');
    })
    .finally(() => {
      setAuthButtonsDisabled(false);
    });
}

function applyView(view) {
  showSaveViewError(null);
  document.getElementById('days-filter').value = view.days || '30';
  document.getElementById('category-filter').value = view.category || '';
  document.getElementById('area-filter').value = view.area || '';
  loadForumPosts(view.area || '');

  if (Number.isFinite(Number(view.lat)) && Number.isFinite(Number(view.lng))) {
    smoothFlyTo(view.lat, view.lng, view.zoom || 13);
  } else {
    const fallback = getSelectedAreaTarget();
    smoothFlyTo(fallback.lat, fallback.lng, fallback.zoom);
  }

  loadIncidents({ fitToResults: false });
}

function renderSavedViews() {
  const list = document.getElementById('saved-views-list');
  if (!savedViews.length) {
    list.innerHTML = '<small>No saved map views yet.</small>';
    return;
  }

  list.innerHTML = savedViews.map((v, idx) => `
    <div class="saved-card">
      <strong style="font-size: 0.9rem;">${escapeHTML(v.name)}</strong><br>
      <small>Last ${escapeHTML(v.days)}d | ${escapeHTML(v.category || 'All Categories')} | ${escapeHTML(v.areaName || 'All SF')}</small>
      <div class="row" style="margin-top: 6px;">
        <button type="button" class="small-btn" style="flex-grow: 1; margin: 0;" onclick="applyView(savedViews[${idx}])">Load View</button>
        <button type="button" class="secondary small-btn" style="margin: 0;" onclick="deleteView(${idx})">Delete</button>
      </div>
    </div>
  `).join('');
}

function deleteView(index) {
  showSaveViewError(null);
  const nextViews = savedViews.filter((_, idx) => idx !== index);
  sendJSON('/api/preferences', 'PUT', { filters: { views: nextViews } })
    .then(res => {
      if (!res.ok) {
        showSaveViewError(res.body.error || 'Could not delete saved view.');
        return;
      }
      savedViews = nextViews;
      renderSavedViews();
    })
    .catch(() => {
      showSaveViewError('Unable to reach the server. Could not delete saved view.');
    });
}

function loadSavedPreferences() {
  fetch('/api/preferences', { cache: 'no-store' })
    .then(res => (res.ok ? res.json() : {}))
    .then(data => {
      savedViews = (data.filters && Array.isArray(data.filters.views)) ? data.filters.views : [];
      renderSavedViews();
      loadIncidents({ fitToResults: false });
    })
    .catch(() => {
      savedViews = [];
      renderSavedViews();
      loadIncidents({ fitToResults: false });
    });
}

function saveCurrentView() {
  const saveBtn = document.getElementById('save-prefs-btn');
  const nameInput = document.getElementById('preset-name');
  const areaSelect = document.getElementById('area-filter');
  const selectedOpt = areaSelect.selectedOptions[0];
  const areaName = (selectedOpt && selectedOpt.dataset.name) ? selectedOpt.dataset.name : 'All SF';
  const catValue = document.getElementById('category-filter').value;
  const catName = catValue || 'All Categories';
  const days = document.getElementById('days-filter').value;
  const center = map.getCenter();

  const newView = {
    name: nameInput.value.trim() || `${areaName} (${catName})`,
    days,
    category: catValue,
    area: areaSelect.value,
    areaName,
    lat: Number(center.lat.toFixed(6)),
    lng: Number(center.lng.toFixed(6)),
    zoom: map.getZoom()
  };

  const existingDuplicate = findDuplicateView(newView);
  if (existingDuplicate) {
    showSaveViewError(
      `A saved map for "Last ${days}d | ${catName} | ${areaName}" already exists as "${existingDuplicate.name}". Change the timeframe, category, or neighborhood to save a new view.`
    );
    return;
  }

  showSaveViewError(null);
  if (saveBtn) saveBtn.disabled = true;

  const nextViews = [newView, ...savedViews];
  sendJSON('/api/preferences', 'PUT', { filters: { views: nextViews } })
    .then(res => {
      if (!res.ok) {
        showSaveViewError(res.body.error || 'Log in first to save views.');
        return;
      }
      savedViews = nextViews;
      nameInput.value = '';
      renderSavedViews();
    })
    .catch(() => {
      showSaveViewError('Unable to reach the server. Please try again.');
    })
    .finally(() => {
      if (saveBtn) saveBtn.disabled = false;
    });
}

document.getElementById('login-btn').addEventListener('click', () => handleAuth('/api/login'));
document.getElementById('signup-btn').addEventListener('click', () => handleAuth('/api/register'));

['auth-username', 'auth-password'].forEach(id => {
  const input = document.getElementById(id);
  input.addEventListener('input', () => showAuthError(null));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleAuth('/api/login');
  });
});

document.getElementById('logout-btn').addEventListener('click', () => {
  sendJSON('/api/logout', 'POST').then(() => updateAuthUI(null));
});

document.getElementById('save-prefs-btn').addEventListener('click', saveCurrentView);

const presetNameInput = document.getElementById('preset-name');
presetNameInput.addEventListener('input', () => showSaveViewError(null));
presetNameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    saveCurrentView();
  }
});

// 6. Neighborhood Forum: Posts (CRUD) & Comments (CRUD + Toggleable Voting)
function loadForumPosts(areaId) {
  const forumSection = document.getElementById('forum-section');
  const forumHint = document.getElementById('forum-hint');
  const postsList = document.getElementById('posts-list');
  const areaLabel = document.getElementById('forum-area-name');

  const openPostIds = Array.from(document.querySelectorAll('.comment-box'))
    .filter(box => box.style.display === 'block')
    .map(box => Number(box.id.replace('comments-', '')));

  if (!areaId) {
    forumSection.style.display = 'none';
    forumHint.style.display = 'block';
    areaLabel.textContent = '';
    return;
  }

  const select = document.getElementById('area-filter');
  const selectedOpt = select.selectedOptions[0];
  areaLabel.textContent = selectedOpt && selectedOpt.dataset.name ? `- ${selectedOpt.dataset.name}` : '';

  forumHint.style.display = 'none';
  forumSection.style.display = 'block';

  fetch(`/api/areas/${areaId}/posts`, { cache: 'no-store' })
    .then(res => (res.ok ? res.json() : []))
    .then(posts => {
      postsList.innerHTML = Array.isArray(posts) && posts.length
        ? posts.map(p => {
            const ownerButtons = isOwner(p)
              ? `<button type="button" class="secondary small-btn" onclick="startEditPost(${p.id})">Edit</button>` +
                `<button type="button" class="danger small-btn" onclick="deletePost(${p.id})">Delete</button>`
              : '';

            return `
              <div class="post-item" id="post-card-${p.id}">
                <strong id="post-title-text-${p.id}">${escapeHTML(p.title)}</strong>
                <small>by ${escapeHTML(p.username)}</small>
                <div class="post-body" id="post-body-text-${p.id}">${escapeHTML(p.body)}</div>
                <div>
                  <button type="button" id="comment-btn-${p.id}" class="secondary small-btn" onclick="toggleComments(${p.id})">
                    Comments (${p.comment_count ?? 0})
                  </button>
                  ${ownerButtons}
                </div>
                <div id="post-edit-box-${p.id}" class="inline-edit" style="display: none;"></div>
                <div id="comments-${p.id}" class="comment-box" style="display: none;"></div>
              </div>
            `;
          }).join('')
        : '<small>No posts in this neighborhood yet.</small>';

      openPostIds.forEach(id => {
        if (document.getElementById(`comments-${id}`)) loadComments(id);
      });
    });
}

function startEditPost(postId) {
  const editBox = document.getElementById(`post-edit-box-${postId}`);
  const titleEl = document.getElementById(`post-title-text-${postId}`);
  const bodyEl = document.getElementById(`post-body-text-${postId}`);
  if (!editBox || !titleEl || !bodyEl) return;

  editBox.innerHTML = `
    <input type="text" id="edit-post-title-${postId}" placeholder="Post title" maxlength="150" />
    <textarea id="edit-post-body-${postId}" rows="2" placeholder="Post details" maxlength="3000"></textarea>
    <div>
      <button type="button" class="small-btn" onclick="saveEditPost(${postId})">Save</button>
      <button type="button" class="secondary small-btn" onclick="cancelEdit('post-edit-box-${postId}')">Cancel</button>
    </div>
  `;

  document.getElementById(`edit-post-title-${postId}`).value = titleEl.textContent;
  document.getElementById(`edit-post-body-${postId}`).value = bodyEl.textContent;
  editBox.style.display = 'block';
}

function saveEditPost(postId) {
  const title = document.getElementById(`edit-post-title-${postId}`).value.trim();
  const body = document.getElementById(`edit-post-body-${postId}`).value.trim();
  if (!title || !body) {
    alert('Title and post body cannot be empty.');
    return;
  }

  sendJSON(`/api/posts/${postId}`, 'PUT', { title, body }).then(res => {
    if (!res.ok) {
      alert(res.body.error || `Could not edit post (HTTP ${res.status}).`);
      return;
    }
    const areaId = document.getElementById('area-filter').value;
    loadForumPosts(areaId);
  });
}

function deletePost(postId) {
  if (!confirm('Delete this post and its comments?')) return;

  sendJSON(`/api/posts/${postId}`, 'DELETE').then(res => {
    if (!res.ok) {
      alert(res.body.error || `Could not delete post (HTTP ${res.status}).`);
      return;
    }
    const areaId = document.getElementById('area-filter').value;
    loadAreas(areaId);
    loadForumPosts(areaId);
  });
}

function toggleComments(postId) {
  const container = document.getElementById(`comments-${postId}`);
  if (!container) return;

  if (container.style.display === 'block') {
    container.style.display = 'none';
    return;
  }
  loadComments(postId);
}

function loadComments(postId) {
  const container = document.getElementById(`comments-${postId}`);
  if (!container) return;
  container.style.display = 'block';

  fetch(`/api/posts/${postId}`, { cache: 'no-store' })
    .then(res => (res.ok ? res.json() : null))
    .then(post => {
      if (!post) return;
      const comments = Array.isArray(post.comments) ? post.comments : [];
      const btn = document.getElementById(`comment-btn-${postId}`);
      if (btn) btn.textContent = `Comments (${comments.length})`;

      const listHtml = comments.length
        ? comments.map(c => {
            const myVote = Number(c.my_vote) || 0;
            const nextUp = myVote === 1 ? 0 : 1;
            const nextDown = myVote === -1 ? 0 : -1;
            const upClass = myVote === 1 ? 'small-btn vote-active' : 'small-btn';
            const downClass = myVote === -1 ? 'secondary small-btn vote-active' : 'secondary small-btn';

            const ownerButtons = isOwner(c)
              ? `<button type="button" class="secondary small-btn" onclick="startEditComment(${c.id}, ${postId})">Edit</button>` +
                `<button type="button" class="danger small-btn" onclick="deleteComment(${c.id}, ${postId})">Delete</button>`
              : '';

            return `
              <div class="comment-item">
                <strong>${escapeHTML(c.username)}:</strong>
                <span id="comment-body-${c.id}">${escapeHTML(c.body)}</span><br>
                <small>Score: ${c.score ?? 0}</small>
                <button type="button" class="${upClass}" onclick="voteComment(${c.id}, ${nextUp}, ${postId})">Up</button>
                <button type="button" class="${downClass}" onclick="voteComment(${c.id}, ${nextDown}, ${postId})">Down</button>
                ${ownerButtons}
                <div id="comment-edit-box-${c.id}" class="inline-edit" style="display: none;"></div>
              </div>
            `;
          }).join('')
        : '<small>No comments yet.</small>';

      container.innerHTML =
        listHtml +
        `<div class="row" style="margin-top: 6px;">` +
        `<input type="text" id="reply-input-${postId}" placeholder="Write a comment..." maxlength="2000" style="margin-bottom: 0;" onkeydown="if (event.key === 'Enter') submitComment(${postId})" />` +
        `<button type="button" class="small-btn" style="margin: 0;" onclick="submitComment(${postId})">Reply</button>` +
        `</div>`;
    });
}

function startEditComment(commentId, postId) {
  const editBox = document.getElementById(`comment-edit-box-${commentId}`);
  const bodyEl = document.getElementById(`comment-body-${commentId}`);
  if (!editBox || !bodyEl) return;

  editBox.innerHTML = `
    <input type="text" id="edit-comment-input-${commentId}" placeholder="Edit your comment" maxlength="2000" onkeydown="if (event.key === 'Enter') saveEditComment(${commentId}, ${postId})" />
    <div>
      <button type="button" class="small-btn" onclick="saveEditComment(${commentId}, ${postId})">Save</button>
      <button type="button" class="secondary small-btn" onclick="cancelEdit('comment-edit-box-${commentId}')">Cancel</button>
    </div>
  `;

  document.getElementById(`edit-comment-input-${commentId}`).value = bodyEl.textContent;
  editBox.style.display = 'block';
}

function saveEditComment(commentId, postId) {
  const body = document.getElementById(`edit-comment-input-${commentId}`).value.trim();
  if (!body) {
    alert('Comment cannot be empty.');
    return;
  }

  sendJSON(`/api/comments/${commentId}`, 'PUT', { body }).then(res => {
    if (!res.ok) {
      alert(res.body.error || `Could not edit comment (HTTP ${res.status}).`);
      return;
    }
    loadComments(postId);
  });
}

function deleteComment(commentId, postId) {
  if (!confirm('Delete this comment?')) return;

  sendJSON(`/api/comments/${commentId}`, 'DELETE').then(res => {
    if (!res.ok) {
      alert(res.body.error || `Could not delete comment (HTTP ${res.status}).`);
      return;
    }
    loadComments(postId);
  });
}

function cancelEdit(elementId) {
  const box = document.getElementById(elementId);
  if (box) {
    box.style.display = 'none';
    box.innerHTML = '';
  }
}

function submitComment(postId) {
  const input = document.getElementById(`reply-input-${postId}`);
  const body = input.value.trim();
  if (!body) return;

  sendJSON(`/api/posts/${postId}/comments`, 'POST', { body }).then(res => {
    if (!res.ok) {
      alert(res.body.error || 'Log in to comment.');
      return;
    }
    loadComments(postId);
  });
}

function voteComment(commentId, value, postId) {
  sendJSON(`/api/comments/${commentId}/vote`, 'PUT', { value }).then(res => {
    if (!res.ok) {
      alert(res.body.error || 'Log in to vote.');
      return;
    }
    loadComments(postId);
  });
}

document.getElementById('post-form').addEventListener('submit', (e) => {
  e.preventDefault();

  const areaId = document.getElementById('area-filter').value;
  const title = document.getElementById('post-title').value.trim();
  const body = document.getElementById('post-body').value.trim();

  sendJSON(`/api/areas/${areaId}/posts`, 'POST', { title, body }).then(res => {
    if (!res.ok) {
      alert(res.body.error || 'Log in to post.');
      return;
    }

    e.target.reset();
    loadAreas(areaId);
    loadForumPosts(areaId);
  });
});

// 7. Filter Listeners & Ordered Startup
document.getElementById('days-filter').addEventListener('change', () => {
  showSaveViewError(null);
  loadIncidents({ fitToResults: true });
});

document.getElementById('category-filter').addEventListener('change', () => {
  showSaveViewError(null);
  loadIncidents({ fitToResults: true });
});

document.getElementById('area-filter').addEventListener('change', (e) => {
  showSaveViewError(null);
  const areaId = e.target.value;
  const target = getSelectedAreaTarget();

  smoothFlyTo(target.lat, target.lng, target.zoom);
  loadIncidents({ fitToResults: false });
  loadForumPosts(areaId);
});

Promise.all([loadCategories(), loadAreas()]).then(() => {
  fetch('/api/me', { cache: 'no-store' })
    .then(res => (res.ok ? res.json() : null))
    .then(data => {
      const user = normalizeUser(data);
      updateAuthUI(user);
      if (!user) loadIncidents({ fitToResults: false });
    })
    .catch(() => {
      updateAuthUI(null);
      loadIncidents({ fitToResults: false });
    });
});