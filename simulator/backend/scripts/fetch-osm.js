/**
 * Download real hospitals and ambulance/rescue stations from OpenStreetMap (Overpass API)
 * and save them to src/data/osm-places.json. `npm run seed` / first server start then use that file.
 *
 * Usage:
 *   npm run fetch-osm
 *   npm run fetch-osm -- --lat 32.0740 --lng 72.6861 --radius 20000
 *
 * Data (c) OpenStreetMap contributors, ODbL. Keep that credit in your report/app.
 */
const fs = require('fs');
const path = require('path');
const { haversineM } = require('../src/lib/geo');

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
};
const CENTER = { lat: Number(arg('lat', 32.074)), lng: Number(arg('lng', 72.6861)) }; // Sargodha
const RADIUS = Number(arg('radius', 20000)); // metres
const MAX_STATIONS = Number(arg('max-stations', 6));
const MAX_HOSPITALS = Number(arg('max-hospitals', 12));

const ENDPOINTS = process.env.OVERPASS_URL
  ? [process.env.OVERPASS_URL]
  : [
      'https://overpass-api.de/api/interpreter',
      'https://overpass.kumi.systems/api/interpreter',
      'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    ];

const around = `(around:${RADIUS},${CENTER.lat},${CENTER.lng})`;
const QUERY = `
[out:json][timeout:60];
(
  nwr["amenity"="hospital"]${around};
  nwr["emergency"="ambulance_station"]${around};
  nwr["amenity"="ambulance_station"]${around};
  nwr["name"~"1122|Rescue",i]${around};
);
out center tags;`;

async function overpass() {
  let lastErr;
  for (const url of ENDPOINTS) {
    try {
      console.log(`Querying ${url} ...`);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'ResQ-Sim-FYP/1.0 (university project)' },
        body: 'data=' + encodeURIComponent(QUERY),
        signal: AbortSignal.timeout(90000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      console.warn(`  failed: ${e.message}`);
    }
  }
  throw new Error(`All Overpass servers failed (${lastErr && lastErr.message}). Try again in a minute.`);
}

function pointOf(el) {
  if (el.type === 'node') return { lat: el.lat, lng: el.lon };
  if (el.center) return { lat: el.center.lat, lng: el.center.lon };
  return null;
}

function build(data) {
  const hospitals = [];
  const stations = [];
  const seen = new Set();

  for (const el of data.elements || []) {
    const t = el.tags || {};
    const p = pointOf(el);
    const name = t.name || t['name:en'];
    if (!p || !name) continue; // unnamed things are not useful in a dashboard
    const osmId = `${el.type}/${el.id}`;
    if (seen.has(osmId)) continue;
    seen.add(osmId);

    const isStation =
      t.emergency === 'ambulance_station' || t.amenity === 'ambulance_station' || /1122|rescue/i.test(name);
    const isHospital = t.amenity === 'hospital';

    if (isStation && !isHospital) {
      stations.push({ name: `SIM: ${name}`, lat: p.lat, lng: p.lng, city: t['addr:city'] || 'Sargodha', osmId });
    } else if (isHospital) {
      const beds = Number(t.beds) > 0 ? Number(t.beds) : 50;
      hospitals.push({
        name,
        lat: p.lat,
        lng: p.lng,
        city: t['addr:city'] || 'Sargodha',
        specialties: t['healthcare:speciality'] ? t['healthcare:speciality'].split(';').map((s) => s.trim()) : ['general'],
        totalBeds: beds,
        availableBeds: Math.max(3, Math.round(beds * 0.1)), // OSM has no live bed data; this is a simulated value
        hasTrauma: t.emergency === 'yes' || /DHQ|district|teaching|trauma|emergency/i.test(name),
        osmId,
      });
    }
  }

  const byDistance = (a, b) => haversineM(CENTER, a) - haversineM(CENTER, b);
  return {
    stations: stations.sort(byDistance).slice(0, MAX_STATIONS),
    hospitals: hospitals.sort(byDistance).slice(0, MAX_HOSPITALS),
  };
}

(async () => {
  const data = await overpass();
  const { stations, hospitals } = build(data);
  const out = {
    attribution: '(c) OpenStreetMap contributors, ODbL',
    fetchedAt: new Date().toISOString(),
    center: CENTER,
    radiusM: RADIUS,
    stations,
    hospitals,
  };
  const file = path.join(__dirname, '..', 'src', 'data', 'osm-places.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 2));

  console.log(`\nSaved ${hospitals.length} hospitals and ${stations.length} stations to src/data/osm-places.json`);
  hospitals.forEach((h) => console.log(`  hospital: ${h.name}${h.hasTrauma ? '  [trauma]' : ''}`));
  stations.forEach((s) => console.log(`  station:  ${s.name}`));
  if (!stations.length) {
    console.log('\nNo ambulance/rescue stations are mapped in OpenStreetMap here. The built-in simulation stations will be used instead.');
  }
  if (!hospitals.length) {
    console.log('\nNo hospitals found. The built-in hospitals will be used instead.');
  }
  console.log('\nNext: npm run seed   (wipes stations/ambulances/hospitals and loads this data)');
})().catch((e) => {
  console.error('ERROR:', e.message);
  process.exit(1);
});
