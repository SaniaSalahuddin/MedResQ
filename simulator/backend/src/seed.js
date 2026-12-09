const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');
const { Station, Ambulance, Hospital, User } = require('./models');

// Real places downloaded from OpenStreetMap by `npm run fetch-osm` (optional).
function loadOsm() {
  try {
    const file = path.join(__dirname, 'data', 'osm-places.json');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// FALLBACK data, used only when src/data/osm-places.json does not exist (or has no stations/hospitals).
// Coordinates are approximate and stations are fictional. Run `npm run fetch-osm` for real OpenStreetMap data.
const STATIONS = [
  { name: 'SIM Station – City Center', lat: 32.0836, lng: 72.6711, city: 'Sargodha' },
  { name: 'SIM Station – University Road', lat: 32.0905, lng: 72.6532, city: 'Sargodha' },
  { name: 'SIM Station – Satellite Town', lat: 32.0612, lng: 72.6975, city: 'Sargodha' },
  { name: 'SIM Station – Faisalabad Road', lat: 32.0521, lng: 72.7203, city: 'Sargodha' },
];

const HOSPITALS = [
  { name: 'DHQ Teaching Hospital Sargodha', lat: 32.0836, lng: 72.6667, specialties: ['trauma', 'general', 'orthopedics'], totalBeds: 400, availableBeds: 35, hasTrauma: true },
  { name: 'Sargodha Medical Complex (demo)', lat: 32.0705, lng: 72.6812, specialties: ['general', 'cardiology'], totalBeds: 120, availableBeds: 14, hasTrauma: false },
  { name: 'Al-Noor Hospital (demo)', lat: 32.0948, lng: 72.6893, specialties: ['general', 'surgery'], totalBeds: 80, availableBeds: 9, hasTrauma: true },
  { name: 'Satellite Town Clinic (demo)', lat: 32.0588, lng: 72.6951, specialties: ['general'], totalBeds: 40, availableBeds: 6, hasTrauma: false },
];

async function seed({ reset = false } = {}) {
  const osm = loadOsm();
  const stationData = osm && osm.stations && osm.stations.length ? osm.stations : STATIONS;
  const hospitalData = osm && osm.hospitals && osm.hospitals.length ? osm.hospitals : HOSPITALS;
  console.log(
    `[seed] stations from ${stationData === STATIONS ? 'built-in fallback' : 'OpenStreetMap'}, ` +
      `hospitals from ${hospitalData === HOSPITALS ? 'built-in fallback' : 'OpenStreetMap'}`
  );
  if (reset) {
    await Promise.all([Station.deleteMany({}), Ambulance.deleteMany({}), Hospital.deleteMany({})]);
  }
  if ((await Station.countDocuments()) === 0) {
    const stations = await Station.insertMany(stationData.map(({ osmId, ...rest }) => rest));
    const ambulances = [];
    let n = 1;
    for (const st of stations) {
      for (let i = 0; i < 2; i++) {
        ambulances.push({
          callSign: `AMB-${String(n++).padStart(2, '0')}`,
          stationId: st._id,
          lat: st.lat,
          lng: st.lng,
          crew: ['Driver', 'Paramedic'],
        });
      }
    }
    await Ambulance.insertMany(ambulances);
    console.log(`[seed] ${stations.length} stations, ${ambulances.length} ambulances`);
  }
  if ((await Hospital.countDocuments()) === 0) {
    await Hospital.insertMany(hospitalData.map(({ osmId, ...rest }) => rest));
    console.log(`[seed] ${hospitalData.length} hospitals`);
  }
  if ((await User.countDocuments()) === 0) {
    await User.create([
      { username: 'dispatcher', passwordHash: await bcrypt.hash('dispatch123', 10), role: 'dispatcher', displayName: 'Demo Dispatcher' },
      { username: 'admin', passwordHash: await bcrypt.hash('admin123', 10), role: 'admin', displayName: 'Demo Admin' },
    ]);
    console.log('[seed] users: dispatcher/dispatch123, admin/admin123 (CHANGE for any shared deployment)');
  }
}

module.exports = { seed };

// `npm run seed` -> connect, wipe geo data and reseed
if (require.main === module) {
  const db = require('./db');
  db.connect()
    .then(() => seed({ reset: true }))
    .then(() => db.disconnect())
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
