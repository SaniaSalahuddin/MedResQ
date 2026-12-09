/**
 * Lightweight hospital download (hospitals only, small fast query, retries, more mirrors).
 * Saves src/data/osm-places.json. Stations are left empty so the built-in simulation stations are used.
 *
 * Usage (from the backend folder):
 *   node scripts/fetch-hospitals.js
 *   node scripts/fetch-hospitals.js --radius 25000 --max 40
 * Data (c) OpenStreetMap contributors, ODbL.
 */
const fs = require('fs');
const path = require('path');
const { haversineM } = require('../src/lib/geo');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const CENTER = { lat: Number(arg('lat', 32.074)), lng: Number(arg('lng', 72.6861)) };
const RADIUS = Number(arg('radius', 25000));
const MAX = Number(arg('max', 40));
const ENDPOINTS = process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.openstreetmap.ru/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const around = `(around:${RADIUS},${CENTER.lat},${CENTER.lng})`;
const QUERY = `[out:json][timeout:25];(nwr["amenity"="hospital"]${around};nwr["healthcare"="hospital"]${around};);out center tags;`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function overpass() {
  let last;
  for (let round = 1; round <= 3; round++) {
    for (const url of ENDPOINTS) {
      try {
        console.log(`[round ${round}] ${url} ...`);
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'ResQ-Sim-FYP/1.0 (university project)' },
          body: 'data=' + encodeURIComponent(QUERY),
          signal: AbortSignal.timeout(60000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (e) { last = e; console.warn(`  failed: ${e.message}`); }
    }
    if (round < 3) { console.log('All servers busy, waiting 20 s...'); await sleep(20000); }
  }
  throw new Error(`All Overpass servers failed (${last && last.message}). Try again later.`);
}

(async () => {
  const data = await overpass();
  const seen = new Set(), hospitals = [];
  for (const el of data.elements || []) {
    const t = el.tags || {};
    const p = el.type === 'node' ? { lat: el.lat, lng: el.lon } : el.center ? { lat: el.center.lat, lng: el.center.lon } : null;
    const name = t.name || t['name:en'];
    const id = `${el.type}/${el.id}`;
    if (!p || !name || seen.has(id)) continue;
    seen.add(id);
    const beds = Number(t.beds) > 0 ? Number(t.beds) : 50;
    hospitals.push({
      name, lat: p.lat, lng: p.lng, city: t['addr:city'] || 'Sargodha',
      specialties: t['healthcare:speciality'] ? t['healthcare:speciality'].split(';').map((s) => s.trim()) : ['general'],
      totalBeds: beds, availableBeds: Math.max(3, Math.round(beds * 0.1)), // simulated: OSM has no live beds
      hasTrauma: t.emergency === 'yes' || /DHQ|district|teaching|trauma|emergency/i.test(name), osmId: id,
    });
  }
  hospitals.sort((a, b) => haversineM(CENTER, a) - haversineM(CENTER, b));
  const out = { attribution: '(c) OpenStreetMap contributors, ODbL', fetchedAt: new Date().toISOString(), center: CENTER, radiusM: RADIUS, stations: [], hospitals: hospitals.slice(0, MAX) };
  const file = path.join(__dirname, '..', 'src', 'data', 'osm-places.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`\nSaved ${out.hospitals.length} hospitals to src/data/osm-places.json`);
  out.hospitals.forEach((h) => console.log(`  ${h.name}${h.hasTrauma ? '  [trauma]' : ''}`));
  console.log('\nNext: npm run seed   then   npm start');
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });