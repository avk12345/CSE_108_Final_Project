// Database: one SQLite file (app.db)
const Database = require("better-sqlite3");

const db = new Database(process.env.DB_FILE || "app.db");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL            -- bcrypt hash (salt is inside it)
  );

  CREATE TABLE IF NOT EXISTS areas (       -- one per neighborhood = one forum each
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE
  );

  CREATE TABLE IF NOT EXISTS incidents (   -- copied from the SFPD API
    id          INTEGER PRIMARY KEY,
    occurred_at TEXT NOT NULL,
    category    TEXT,
    description TEXT,
    lat         REAL NOT NULL,
    lng         REAL NOT NULL,
    area_id     INTEGER REFERENCES areas(id)
  );
  CREATE INDEX IF NOT EXISTS idx_incidents_date ON incidents(occurred_at);

  CREATE TABLE IF NOT EXISTS posts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    area_id    INTEGER NOT NULL REFERENCES areas(id),
    user_id    INTEGER NOT NULL REFERENCES users(id),
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS comments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id    INTEGER NOT NULL REFERENCES posts(id),
    user_id    INTEGER NOT NULL REFERENCES users(id),
    body       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS votes (       -- +1 / -1, one per user per comment
    user_id    INTEGER NOT NULL REFERENCES users(id),
    comment_id INTEGER NOT NULL REFERENCES comments(id),
    value      INTEGER NOT NULL,
    PRIMARY KEY (user_id, comment_id)
  );

  CREATE TABLE IF NOT EXISTS preferences ( -- saved map filters, stored as JSON text
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    filters TEXT NOT NULL
  );
`);

module.exports = db;
