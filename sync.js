// Copies recent SFPD incident reports from open data API into database

const db = require("./db");

const API = "https://data.sf.gov/resource/wg3w-h783.json"; // Police Department Incident Reports from online reports
const DAYS = 30; // how far back to load

async function syncIncidents(fetchFn = fetch) {
  const since = new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 19);

  // SoQL query: only rows that have a location and a neighborhood
  const query =
    `$where=incident_datetime >= '${since}' AND latitude IS NOT NULL AND analysis_neighborhood IS NOT NULL` +
    `&$select=row_id,incident_datetime,incident_category,incident_description,latitude,longitude,analysis_neighborhood` +
    `&$limit=10000`;

  const response = await fetchFn(`${API}?${encodeURI(query)}`);
  if (!response.ok) throw new Error("SFPD API error: " + response.status);
  const rows = await response.json();

  const addArea = db.prepare("INSERT OR IGNORE INTO areas (name) VALUES (?)");
  const getArea = db.prepare("SELECT id FROM areas WHERE name = ?");
  const addIncident = db.prepare(`
    INSERT OR REPLACE INTO incidents (id, occurred_at, category, description, lat, lng, area_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);

  // one transaction 
  db.transaction(() => {
    for (const r of rows) {
      addArea.run(r.analysis_neighborhood);
      const area = getArea.get(r.analysis_neighborhood);
      addIncident.run(
        Number(r.row_id),
        r.incident_datetime,
        r.incident_category || "Other",
        r.incident_description || "",
        Number(r.latitude),
        Number(r.longitude),
        area.id
      );
    }
    db.prepare("DELETE FROM incidents WHERE occurred_at < ?").run(since); // drop old rows
  })();

  return rows.length;
}

module.exports = { syncIncidents };

if (require.main === module) {
  syncIncidents()
    .then((n) => console.log(`Loaded ${n} incidents.`))
    .catch((e) => console.error(e.message));
}
