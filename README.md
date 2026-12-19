# SF Crime & Safety Map: Interactive SFPD Incident Tracker & Forum

A full-stack web application that plots recent San Francisco Police Department (SFPD) incident reports on an interactive Leaflet map, paired with salted-password user accounts, multi-view saved map presets, and per-neighborhood discussion forums.

**Live Site:** [https://crimemap.danielnotes.stream](https://crimemap.danielnotes.stream)

## Table of Contents

- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Frontend Architecture (`public/`)](#frontend-architecture-public)
- [Backend & Database Architecture](#backend--database-architecture)
- [Database Schema (`db.js`)](#database-schema-dbjs)
- [API Reference (`server.js`)](#api-reference-serverjs)
- [Running Locally](#running-locally)
- [Environment Variables](#environment-variables)

## Tech Stack

- **Frontend:** HTML5, CSS3, Vanilla JavaScript, Leaflet `1.9.4` (OpenStreetMap tiles, Canvas marker renderer)
- **Backend:** Node.js (CommonJS), Express `5.3`, `express-session`, `bcryptjs`, `better-sqlite3`
- **Database:** SQLite (`app.db`) with foreign-key enforcement enabled
- **Hosting:** Deployed live on Cloudflare (`crimemap.danielnotes.stream`)
- **External Data Source:** San Francisco Open Data — SFPD Incident Reports API (`wg3w-h783`)

## Project Structure

```text
CSE_108_Final_Project/
├── db.js               # Initializes SQLite (app.db), foreign keys, tables, and indexes
├── server.js           # Express server: auth, SFPD queries, preferences, forum CRUD & voting
├── sync.js             # Pulls the last 30 days of geolocated SFPD reports into SQLite
├── package.json        # Node dependencies and start script
├── package-lock.json   # Locked dependency tree
├── requirements.txt    # Early Node/Leaflet setup notes
└── public/
    ├── index.html      # Sidebar and full-height map layout (Account, Filters, Forum)
    └── map.js          # Leaflet map rendering, smooth panning, filter sync, and forum CRUD UI
```

## Frontend Architecture (`public/`)

The frontend is served statically from `public/` by Express and uses a two-column layout: a `370px` scrollable sidebar alongside a full-height Leaflet map (`#map`).

### 1. Interactive SFPD Map & Filtering

- **Multi-Filter Controls:** Users can filter plotted incidents by timeframe (`Last 30 Days`, `Last 14 Days`, `Last 7 Days`), crime category, and SF neighborhood.
- **Neighborhood Metadata & Live Incident Count:** The neighborhood dropdown displays each area's 30-day incident count alongside its active forum post count (for example, `Marina (42 · 2 posts)`), while a live status line (`#incident-count`) below the filters displays the exact count of currently plotted incidents—or clearly states when zero incidents match the active filter combination.
- **Canvas Marker Rendering:** The map initializes with `preferCanvas: true` so up to 3,000 `L.circleMarker` points draw on a single HTML5 `<canvas>` rather than thousands of individual SVG DOM elements. Clicking any marker opens a popup showing the crime category, description, neighborhood, and incident date.
- **Smooth Camera Transitions & Anti-Jitter Logic:**
  - Switching neighborhoods, crime categories, timeframes, or saved views smoothly transitions the viewport using `map.flyTo()` and `map.flyToBounds()` (configured with `duration: 1.0` and `easeLinearity: 0.25`) instead of hard-snapping on cross-city jumps.
  - The OpenStreetMap tile layer uses `keepBuffer: 4` and `updateWhenIdle: false` to keep nearby tiles cached and avoid blank gray flashes during cross-city pans.
  - A deadzone guard (`zoomDelta < 0.05 && pixelDist < 4`) skips animation entirely when switching between two views at the same coordinates and zoom level, preventing in-place micro-stutter. Short same-zoom adjustments (`pixelDist < 150`) use a smooth lateral `map.panTo()` without a zoom-out arc.
  - `map.stop()` cancels in-progress flights before starting a new one, and an incrementing `incidentsRequestId` counter discards out-of-order `/api/incidents` responses when clicking rapidly.
- **Ordered Startup:** On page load, `Promise.all([loadCategories(), loadAreas()])` resolves before checking `/api/me`, ensuring all filter `<option>` elements exist before applying user state or loading incidents.

### 2. Accounts & Multi-View Saved Maps

- **Session-Aware UI & Inline Validation:** On startup and after login/registration/logout, `updateAuthUI()` toggles logged-out and logged-in views without reloading the page. `normalizeUser()` accepts both `{ user: { id, username } }` (from `/api/me`) and flat `{ id, username }` payloads (from `/api/login` and `/api/register`). Missing fields, length/character violations, unregistered usernames, and wrong passwords display inline inside `#auth-error` instead of browser `alert()` popups, with `Enter`-key login support and temporary button disabling while requests are in flight.
- **Saved Map Presets & Duplicate Prevention:** Signed-in users can save multiple named views via `PUT /api/preferences` (supporting `Enter`-key submission). Each preset stores its custom name (or an auto-generated `<Area> (<Category>)` label), `days`, `category`, `area`, `areaName`, map center (`lat`, `lng`), and `zoom`. Before saving, the client checks existing presets by `(days, category, area)`—ignoring custom names—and displays an inline warning in `#save-view-error` if that filter combination is already saved.

### 3. Neighborhood Discussion Forum

- **Per-Neighborhood Threads:** Selecting a neighborhood displays its discussion board, lets signed-in users publish new safety alerts/posts, and keeps open comment threads expanded across auth state changes.
- **Collapsible Comments & Toggleable Voting:** Clicking `Comments (N)` toggles a post's reply thread open or closed, refreshes the live count, and lets signed-in users post replies (with `Enter`-key support) or cast `+1` / `-1` votes. Active votes are highlighted (`.vote-active`), and clicking an already-active `Up` or `Down` button again sends `value: 0` to clear the vote.
- **Dynamic Ownership Controls:** `isOwner()` dynamically compares the currently signed-in user against each post and comment's `user_id` (falling back to a trimmed, case-insensitive `username` check). Inline **Edit** and **Delete** controls render strictly for the signed-in author—for any registered account—without hardcoding usernames.
- **Safe Client Requests & Rendering:** `escapeHTML()` sanitizes user-submitted titles, post bodies, comments, preset names, and inline error banners before injecting markup, `sendJSON()` safely handles empty/`204` responses, and dynamic `GET` requests pass `{ cache: "no-store" }` to avoid stale data. Creating or deleting a post also refreshes the neighborhood dropdown post counts.

## Backend & Database Architecture

### Password Salting, Hashing, Validation & Sessions (`server.js`)

- **Shared Field Validation:** Both `POST /api/register` and `POST /api/login` run `validateAuthFields()` to trim usernames and check username format (`/^[A-Za-z0-9_]{3,20}$/`) and password length (`8`–`72` characters), returning `400` with detailed field-level error messages when inputs are missing or out of bounds.
- **Registration (`POST /api/register`):** Rejects duplicate usernames (`409`) and hashes passwords with `bcrypt.hashSync(password, 10)`. A unique random salt is generated per user and stored inside the resulting hash in `users.password_hash`.
- **Login (`POST /api/login`):** Looks up the username first—returning `404` with a prompt to register if the account does not exist—then uses `bcrypt.compareSync()` to verify the password against the stored salted hash, returning `401` on an invalid password.
- **Sessions:** Authenticated sessions store `req.session.userId` via `express-session` using an `httpOnly`, `sameSite: "lax"`, `secure: "auto"` cookie with a 7-day `maxAge` and `trust proxy` enabled for reverse-proxy deployments (such as Cloudflare and Render).
- **Authorization & Duplicate-View Enforcement:** Protected endpoints use `requireLogin` (`401` if unauthenticated). All `PUT` and `DELETE` routes for posts and comments verify `row.user_id === req.session.userId` on the server and return `403 Forbidden` on mismatch. `PUT /api/preferences` also checks incoming saved map views by `(days, category, area)` and returns `409 Conflict` when adding a duplicate filter combination, while still allowing deletion of existing entries.

### SFPD Open Data Sync (`sync.js`)

- Queries `https://data.sf.gov/resource/wg3w-h783.json` using SoQL for the last 30 days of reports that include both coordinates (`latitude`) and an `analysis_neighborhood` (up to `10,000` rows).
- Runs inside a single SQLite transaction (`db.transaction`) that inserts new neighborhoods (`INSERT OR IGNORE`), upserts incidents (`INSERT OR REPLACE`), and deletes incidents older than 30 days.
- Triggered automatically on server startup whenever `incidents` is empty or the newest stored `occurred_at` timestamp is more than 2 days old. It can also be run manually with `node sync.js`.

## Database Schema (`db.js`)

`db.js` opens `app.db` (or `process.env.DB_FILE`), enables `PRAGMA foreign_keys = ON`, and creates seven tables:

| Table | Key Columns | Purpose |
| :--- | :--- | :--- |
| `users` | `id` (PK), `username` (`UNIQUE COLLATE NOCASE`), `password_hash` | Registered accounts and salted bcrypt hashes |
| `areas` | `id` (PK), `name` (`UNIQUE`) | SF neighborhoods (one discussion forum per area) |
| `incidents` | `id` (PK), `occurred_at` (indexed), `category`, `description`, `lat`, `lng`, `area_id` (FK) | Cached 30-day SFPD incident reports |
| `posts` | `id` (PK), `area_id` (FK), `user_id` (FK), `title`, `body`, `created_at` | Neighborhood forum alerts and posts |
| `comments` | `id` (PK), `post_id` (FK), `user_id` (FK), `body`, `created_at` | Replies attached to forum posts |
| `votes` | `user_id` (FK), `comment_id` (FK), `value` — PK `(user_id, comment_id)` | One `+1` or `-1` vote per user per comment |
| `preferences` | `user_id` (PK, FK), `filters` (JSON text) | Per-user saved map view presets |

Because `foreign_keys = ON` is active without `ON DELETE CASCADE`, `DELETE /api/posts/:id` runs in a transaction that removes child comment `votes`, then child `comments`, and finally the `posts` row.

## API Reference (`server.js`)

| Category | Method & Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| Auth | `POST /api/register` | Public | Validate fields, hash password with bcrypt, start session (`201` / `400` / `409`) |
| Auth | `POST /api/login` | Public | Validate fields, check user existence (`404`), verify bcrypt password (`200` / `401`) |
| Auth | `POST /api/logout` | Public | Destroy active session (`200`) |
| Auth | `GET /api/me` | Public | Return `{ user: { id, username } }` or `{ user: null }` |
| Preferences | `GET /api/preferences` | Login | Return `{ filters }` for the logged-in user |
| Preferences | `PUT /api/preferences` | Login | Save updated `{ filters }` JSON; rejects duplicate `(days, category, area)` views (`409`) |
| Map Data | `GET /api/incidents` | Public | Filter incidents via `?days=30&category=...&area=...` (max 3,000 rows) |
| Map Data | `GET /api/categories` | Public | List crime categories ordered by incident count descending |
| Map Data | `GET /api/areas` | Public | List areas with 30-day incident count, average `lat`/`lng`, and post count |
| Map Data | `GET /api/areas/:id/stats` | Public | Return `{ area, byCategory }` counts for one neighborhood |
| Forum | `GET /api/areas/:id/posts` | Public | List posts for an area with `user_id`, `username`, and `comment_count` |
| Forum | `POST /api/areas/:id/posts` | Login | Create a post (`title` max 150 chars, `body` max 3,000 chars) |
| Forum | `GET /api/posts/:id` | Public | Fetch one post and its comments with `user_id`, `score`, and `my_vote` |
| Forum | `PUT /api/posts/:id` | Owner | Update `title` and `body` of your own post (`403` if not author) |
| Forum | `DELETE /api/posts/:id` | Owner | Transactionally delete your own post, its comments, and their votes |
| Forum | `POST /api/posts/:id/comments` | Login | Add a comment (`body` max 2,000 chars) to a post |
| Forum | `PUT /api/comments/:id` | Owner | Update `body` of your own comment (`403` if not author) |
| Forum | `DELETE /api/comments/:id` | Owner | Delete your own comment and its votes (`403` if not author) |
| Forum | `PUT /api/comments/:id/vote` | Login | Set comment vote (`{ value: 1 }`, `-1`, or `0` to clear) and return `{ score }` |

## Running Locally

Requires **Node.js 22+** (required by `better-sqlite3@13.2.0`; tested on Node `v24`).

```bash
git clone [https://github.com/avk12345/CSE_108_Final_Project.git](https://github.com/avk12345/CSE_108_Final_Project.git)
cd CSE_108_Final_Project
npm install
npm start
```

Open `http://localhost:3000` in your browser. On the first launch, the server creates `app.db` automatically and syncs the last 30 days of SFPD incident reports.

To manually refresh incident data at any time:

```bash
node sync.js
```

## Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3000` | Port Express listens on |
| `DB_FILE` | `app.db` | Path to the SQLite database file |
| `SESSION_SECRET` | `dev-secret-change-me` | Secret used to sign `express-session` cookies (set a strong value in production) |
