# CSE 108 Final Project — Interactive Crime & Safety Map

A full-stack web application that plots official crime data and community-submitted incident reports on an interactive map, complete with hashed/salted user authentication, category filtering, and saved user map preferences.

## Tech Stack
* **Frontend:** HTML, CSS, Vanilla JavaScript, Leaflet.js (OpenStreetMap)
* **Backend:** Python, Flask, SQLAlchemy, Werkzeug Security

## Planned Project Structure
```text
CSE_108_Final_Project/
├── app.py              # Flask routes (Auth + /api/incidents + /api/preferences)
├── models.py           # SQLAlchemy User and Incident tables
├── seed.py             # Script to populate initial crime CSV records
├── requirements.txt    # Python dependencies (flask, flask-sqlalchemy, werkzeug)
├── templates/
│   └── index.html      # Main map and sidebar UI
└── static/
    ├── map.js          # Leaflet map rendering, filters, and fetch() handoffs
    └── style.css       # Custom layout and sidebar styling
```

## API Endpoints & Task Split
* **Authentication (`POST /api/signup`, `POST /api/login`, `POST /api/logout`) — Leo**
  * User registration and login using hashed/salted passwords (`werkzeug.security`) and Flask sessions.
* **Database, Seeding & Incident API (`models.py`, `seed.py`, `GET`/`POST /api/incidents`, `POST /api/preferences`) — Daniel**
  * SQLAlchemy models, initial crime CSV seeding, and database query/insert endpoints.
* **Map & Frontend UI (`templates/index.html`, `static/map.js`, `static/style.css`) — Anish**
  * Leaflet.js map rendering, category filtering, click-to-drop-pin reporting, and user profile map sync.

## Added on 12/8 
# Crime Map Forum: database, server and sync

Database + salted-password part of the project. The front end (map and forum pages) goes in a `public/` folder,
which `server.js` already serves. Dependencies are listed in `requirements.txt`/ will be in the json.

## Files

| File | What it does |
|---|---|
| `db.js` | Creates the SQLite database (`app.db`) and its tables: users, areas, incidents, posts, comments, votes, preferences |
| `server.js` | Express server: sign up / login / logout, map data, forum posts, comments and votes |
| `sync.js` | Copies the last 30 days of SFPD incident reports from the city's open data API into the database |

## How passwords are salted and hashed

- **Sign up** (`server.js`, `POST /api/register`): `bcrypt.hashSync(password, 10)` creates a new random **salt**,
  mixes it into the password and hashes it slowly on purpose.
- Only the hash is stored, in `users.password_hash` (`db.js`). The salt is part of the hash string, so two users
  with the same password get different hashes.
- **Login** (`POST /api/login`): `bcrypt.compareSync` hashes the typed password with the stored salt and compares.
  A wrong username and a wrong password give the same error message.
- After login the user id is kept in a session cookie (`express-session`).