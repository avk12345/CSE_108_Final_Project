const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const db = require("./db");
const { syncIncidents } = require("./sync");

const app = express();
app.set("trust proxy", 1); // needed when hosted behind a proxy (Cloudflare, Render, etc.)
app.use(express.json());
app.use(
  session({
    secret: process.env.SESSION_SECRET || "dev-secret-change-me",
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "lax", secure: "auto", maxAge: 7 * 24 * 60 * 60 * 1000 },
  })
);
app.use(express.static("public")); // the front end lives in /public

// Use this on any route that needs a logged-in user
function requireLogin(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: "Please log in first." });
  next();
}

// Detailed field validation shared by /api/register and /api/login
function validateAuthFields(username, password) {
  const errors = [];
  const cleanUser = typeof username === "string" ? username.trim() : "";
  const cleanPass = typeof password === "string" ? password : "";

  if (!cleanUser) {
    errors.push("Missing username. Please enter a username (3-20 characters).");
  } else if (cleanUser.length < 3) {
    errors.push(`Username is too short (${cleanUser.length}/3 minimum characters).`);
  } else if (cleanUser.length > 20) {
    errors.push(`Username is too long (${cleanUser.length}/20 maximum characters).`);
  } else if (!/^[A-Za-z0-9_]+$/.test(cleanUser)) {
    errors.push("Username can only contain letters, numbers, and underscores.");
  }

  if (!cleanPass) {
    errors.push("Missing password. Please enter a password (at least 8 characters).");
  } else if (cleanPass.length < 8) {
    errors.push(`Password is too short (${cleanPass.length}/8 minimum characters).`);
  } else if (cleanPass.length > 72) {
    errors.push(`Password is too long (${cleanPass.length}/72 maximum characters).`);
  }

  return { cleanUser, cleanPass, errors };
}

// Normalized filter fingerprint for duplicate saved-map detection (ignores custom name)
function getSavedViewKey(view) {
  const days = String(view && view.days ? view.days : "30").trim();
  const category = String(view && view.category ? view.category : "").trim().toLowerCase();
  const area = String(view && view.area ? view.area : "").trim();
  return `${days}|${category}|${area}`;
}

// accounts

app.post("/api/register", (req, res) => {
  const body = req.body || {};
  const { cleanUser, cleanPass, errors } = validateAuthFields(body.username, body.password);
  if (errors.length) {
    return res.status(400).json({ error: errors.join(" "), errors });
  }
  if (db.prepare("SELECT id FROM users WHERE username = ?").get(cleanUser)) {
    return res.status(409).json({
      error: "That username is already taken. Click Log In or choose a different username.",
    });
  }

  // bcrypt makes a random salt, mixes it into the password and hashes it
  // The salt is stored inside the hash string
  const hash = bcrypt.hashSync(cleanPass, 10);
  const result = db.prepare("INSERT INTO users (username, password_hash) VALUES (?, ?)").run(cleanUser, hash);

  req.session.userId = Number(result.lastInsertRowid);
  res.status(201).json({ id: req.session.userId, username: cleanUser });
});

app.post("/api/login", (req, res) => {
  const body = req.body || {};
  const { cleanUser, cleanPass, errors } = validateAuthFields(body.username, body.password);
  if (errors.length) {
    return res.status(400).json({ error: errors.join(" "), errors });
  }

  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(cleanUser);
  if (!user) {
    return res.status(404).json({
      error: `The username "${cleanUser}" doesn't exist yet. Please click Register to create an account.`,
    });
  }

  // compare rehashes the typed password with the salt from the stored hash
  if (!bcrypt.compareSync(cleanPass, user.password_hash)) {
    return res.status(401).json({ error: "Invalid password for this username. Please try again." });
  }

  req.session.userId = user.id;
  res.json({ id: user.id, username: user.username });
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

// Returns null if not logged in
app.get("/api/me", (req, res) => {
  const user = req.session.userId
    ? db.prepare("SELECT id, username FROM users WHERE id = ?").get(req.session.userId)
    : null;
  res.json({ user: user || null });
});

app.get("/api/preferences", requireLogin, (req, res) => {
  const row = db.prepare("SELECT filters FROM preferences WHERE user_id = ?").get(req.session.userId);
  res.json({ filters: row ? JSON.parse(row.filters) : null });
});

app.put("/api/preferences", requireLogin, (req, res) => {
  const incomingFilters =
    req.body && typeof req.body.filters === "object" && req.body.filters !== null ? req.body.filters : {};

  if (Array.isArray(incomingFilters.views)) {
    const existingRow = db.prepare("SELECT filters FROM preferences WHERE user_id = ?").get(req.session.userId);
    let existingViews = [];
    if (existingRow) {
      try {
        const parsed = JSON.parse(existingRow.filters);
        if (parsed && Array.isArray(parsed.views)) existingViews = parsed.views;
      } catch {
        existingViews = [];
      }
    }

    // Enforce uniqueness whenever adding/keeping views, while still allowing deletions of older duplicates
    if (incomingFilters.views.length >= existingViews.length) {
      const seen = new Map();
      for (const view of incomingFilters.views) {
        const key = getSavedViewKey(view);
        if (seen.has(key)) {
          const existing = seen.get(key);
          const days = String(view && view.days ? view.days : "30").trim();
          const catName = (view && view.category) || "All Categories";
          const areaName = (view && view.areaName) || "All SF";
          const existingName = (existing && existing.name) || `${areaName} (${catName})`;
          return res.status(409).json({
            error: `A saved map for "Last ${days}d | ${catName} | ${areaName}" already exists as "${existingName}". Change the timeframe, category, or neighborhood to save a new view.`,
          });
        }
        seen.set(key, view);
      }
    }
  }

  const filters = JSON.stringify(incomingFilters);
  db.prepare("INSERT OR REPLACE INTO preferences (user_id, filters) VALUES (?, ?)").run(req.session.userId, filters);
  res.json({ ok: true });
});

// map data

// GET /api/incidents?days=30&category=Assault,Burglary&area=3
app.get("/api/incidents", (req, res) => {
  const days = Number(req.query.days) || 30;
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  let sql = `SELECT i.id, i.occurred_at, i.category, i.description, i.lat, i.lng, a.name AS area
             FROM incidents i JOIN areas a ON a.id = i.area_id
             WHERE i.occurred_at >= ?`;
  const params = [since];

  if (req.query.category) {
    const cats = String(req.query.category).split(",");
    sql += ` AND i.category IN (${cats.map(() => "?").join(",")})`;
    params.push(...cats);
  }
  if (req.query.area) {
    sql += " AND i.area_id = ?";
    params.push(Number(req.query.area));
  }
  sql += " ORDER BY i.occurred_at DESC LIMIT 3000";

  res.json(db.prepare(sql).all(...params));
});

// GET /api/categories -> list for the filter dropdown
app.get("/api/categories", (req, res) => {
  const rows = db.prepare("SELECT category FROM incidents GROUP BY category ORDER BY COUNT(*) DESC").all();
  res.json(rows.map((r) => r.category));
});

// GET /api/areas -> every neighborhood with its incident count, a centre point and post count
app.get("/api/areas", (req, res) => {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const rows = db
    .prepare(
      `SELECT a.id, a.name, COUNT(i.id) AS incidents, AVG(i.lat) AS lat, AVG(i.lng) AS lng,
              (SELECT COUNT(*) FROM posts p WHERE p.area_id = a.id) AS posts
       FROM areas a LEFT JOIN incidents i ON i.area_id = a.id AND i.occurred_at >= ?
       GROUP BY a.id ORDER BY a.name`
    )
    .all(since);
  res.json(rows);
});

// GET /api/areas/:id/stats -> incidents by category (for a chart)
app.get("/api/areas/:id/stats", (req, res) => {
  const area = db.prepare("SELECT * FROM areas WHERE id = ?").get(req.params.id);
  if (!area) return res.status(404).json({ error: "Area not found." });
  const byCategory = db
    .prepare("SELECT category, COUNT(*) AS count FROM incidents WHERE area_id = ? GROUP BY category ORDER BY count DESC")
    .all(area.id);
  res.json({ area, byCategory });
});

// forum

// All posts in one neighborhood's forum
app.get("/api/areas/:id/posts", (req, res) => {
  const posts = db
    .prepare(
      `SELECT p.id, p.user_id, p.title, p.body, p.created_at, u.username,
              (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comment_count
       FROM posts p JOIN users u ON u.id = p.user_id
       WHERE p.area_id = ? ORDER BY p.id DESC`
    )
    .all(req.params.id);
  res.json(posts);
});

app.post("/api/areas/:id/posts", requireLogin, (req, res) => {
  const reqBody = req.body || {};
  const title = typeof reqBody.title === "string" ? reqBody.title.trim() : "";
  const body = typeof reqBody.body === "string" ? reqBody.body.trim() : "";
  if (!title || !body || title.length > 150 || body.length > 3000) {
    return res.status(400).json({ error: "Title (max 150) and body (max 3000) are required." });
  }
  if (!db.prepare("SELECT id FROM areas WHERE id = ?").get(req.params.id)) {
    return res.status(404).json({ error: "Area not found." });
  }
  const result = db
    .prepare("INSERT INTO posts (area_id, user_id, title, body) VALUES (?, ?, ?, ?)")
    .run(req.params.id, req.session.userId, title, body);
  res.status(201).json({ id: Number(result.lastInsertRowid) });
});

// One post with its comments
app.get("/api/posts/:id", (req, res) => {
  const post = db
    .prepare(
      `SELECT p.id, p.area_id, p.user_id, p.title, p.body, p.created_at, u.username
       FROM posts p JOIN users u ON u.id = p.user_id WHERE p.id = ?`
    )
    .get(req.params.id);
  if (!post) return res.status(404).json({ error: "Post not found." });

  post.comments = db
    .prepare(
      `SELECT c.id, c.user_id, c.body, c.created_at, u.username,
              COALESCE((SELECT SUM(value) FROM votes WHERE comment_id = c.id), 0) AS score,
              COALESCE((SELECT value FROM votes WHERE comment_id = c.id AND user_id = ?), 0) AS my_vote
       FROM comments c JOIN users u ON u.id = c.user_id
       WHERE c.post_id = ? ORDER BY score DESC, c.id`
    )
    .all(req.session.userId || 0, post.id);
  res.json(post);
});

// Edit your own post
app.put("/api/posts/:id", requireLogin, (req, res) => {
  const reqBody = req.body || {};
  const title = typeof reqBody.title === "string" ? reqBody.title.trim() : "";
  const body = typeof reqBody.body === "string" ? reqBody.body.trim() : "";
  if (!title || !body || title.length > 150 || body.length > 3000) {
    return res.status(400).json({ error: "Title (max 150) and body (max 3000) are required." });
  }
  const post = db.prepare("SELECT * FROM posts WHERE id = ?").get(req.params.id);
  if (!post) return res.status(404).json({ error: "Post not found." });
  if (post.user_id !== req.session.userId) {
    return res.status(403).json({ error: "You can only edit your own posts." });
  }
  db.prepare("UPDATE posts SET title = ?, body = ? WHERE id = ?").run(title, body, req.params.id);
  res.json({ ok: true });
});

// Delete your own post (and its comments/votes in foreign-key-safe order)
app.delete("/api/posts/:id", requireLogin, (req, res) => {
  const post = db.prepare("SELECT * FROM posts WHERE id = ?").get(req.params.id);
  if (!post) return res.status(404).json({ error: "Post not found." });
  if (post.user_id !== req.session.userId) {
    return res.status(403).json({ error: "You can only delete your own posts." });
  }
  db.transaction((postId) => {
    db.prepare("DELETE FROM votes WHERE comment_id IN (SELECT id FROM comments WHERE post_id = ?)").run(postId);
    db.prepare("DELETE FROM comments WHERE post_id = ?").run(postId);
    db.prepare("DELETE FROM posts WHERE id = ?").run(postId);
  })(req.params.id);
  res.json({ ok: true });
});

app.post("/api/posts/:id/comments", requireLogin, (req, res) => {
  const reqBody = req.body || {};
  const body = typeof reqBody.body === "string" ? reqBody.body.trim() : "";
  if (!body || body.length > 2000) return res.status(400).json({ error: "Comment (max 2000) is required." });
  if (!db.prepare("SELECT id FROM posts WHERE id = ?").get(req.params.id)) {
    return res.status(404).json({ error: "Post not found." });
  }
  const result = db
    .prepare("INSERT INTO comments (post_id, user_id, body) VALUES (?, ?, ?)")
    .run(req.params.id, req.session.userId, body);
  res.status(201).json({ id: Number(result.lastInsertRowid) });
});

// Vote on a comment: body { value: 1 } or { value: -1 } or { value: 0 } to remove your vote
app.put("/api/comments/:id/vote", requireLogin, (req, res) => {
  const value = Number((req.body || {}).value);
  if (![1, -1, 0].includes(value)) return res.status(400).json({ error: "value must be 1, -1 or 0." });
  if (!db.prepare("SELECT id FROM comments WHERE id = ?").get(req.params.id)) {
    return res.status(404).json({ error: "Comment not found." });
  }

  if (value === 0) {
    db.prepare("DELETE FROM votes WHERE user_id = ? AND comment_id = ?").run(req.session.userId, req.params.id);
  } else {
    db.prepare("INSERT OR REPLACE INTO votes (user_id, comment_id, value) VALUES (?, ?, ?)").run(
      req.session.userId,
      req.params.id,
      value
    );
  }
  const { score } = db.prepare("SELECT COALESCE(SUM(value), 0) AS score FROM votes WHERE comment_id = ?").get(req.params.id);
  res.json({ score });
});

// Edit your own comment
app.put("/api/comments/:id", requireLogin, (req, res) => {
  const reqBody = req.body || {};
  const body = typeof reqBody.body === "string" ? reqBody.body.trim() : "";
  if (!body || body.length > 2000) {
    return res.status(400).json({ error: "Comment (max 2000) is required." });
  }
  const comment = db.prepare("SELECT * FROM comments WHERE id = ?").get(req.params.id);
  if (!comment) return res.status(404).json({ error: "Comment not found." });
  if (comment.user_id !== req.session.userId) {
    return res.status(403).json({ error: "You can only edit your own comments." });
  }
  db.prepare("UPDATE comments SET body = ? WHERE id = ?").run(body, req.params.id);
  res.json({ ok: true });
});

// Delete your own comment
app.delete("/api/comments/:id", requireLogin, (req, res) => {
  const comment = db.prepare("SELECT * FROM comments WHERE id = ?").get(req.params.id);
  if (!comment) return res.status(404).json({ error: "Comment not found." });
  if (comment.user_id !== req.session.userId) {
    return res.status(403).json({ error: "You can only delete your own comments." });
  }
  db.prepare("DELETE FROM votes WHERE comment_id = ?").run(req.params.id);
  db.prepare("DELETE FROM comments WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

// start

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));

  // Load crime data on startup if we have none or it is more than 2 days old
  const newest = db.prepare("SELECT MAX(occurred_at) AS newest FROM incidents").get().newest;
  const stale = !newest || Date.now() - new Date(newest).getTime() > 2 * 24 * 60 * 60 * 1000;
  if (stale) {
    syncIncidents()
      .then((n) => console.log(`Loaded ${n} incidents from the SFPD API`))
      .catch((e) => console.log("Could not load incidents:", e.message));
  }
}

module.exports = app;