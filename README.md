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
