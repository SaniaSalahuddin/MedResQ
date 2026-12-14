
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');

const { Station, Ambulance, Hospital, User } = require('./models');

// Load OpenStreetMap data if available.
function loadOsm() {
  try {
    const file = path.join(__dirname, 'data', 'osm-places.json');

    if (!fs.existsSync(file)) return null;

    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    console.error('[seed] Could not load OSM data:', error.message);
    return null;
  }
}

// Demo station locations.
// These are placeholders, NOT verified Rescue 1122 station locations.
const STATIONS = [
  {
    name: 'Demo Station - City Center',
    lat: 32.0836,
    lng: 72.6711,
    city: 'Sargodha'
  },
  {
    name: 'Demo Station - University Road',
    lat: 32.0905,
    lng: 72.6532,
    city: 'Sargodha'
  },
  {
    name: 'Demo Station - Satellite Town',
    lat: 32.0612,
    lng: 72.6975,
    city: 'Sargodha'
  },
  {
    name: 'Demo Station - Faisalabad Road',
    lat: 32.0521,
    lng: 72.7203,
    city: 'Sargodha'
  }
];

// Hospital coordinates are a mixture of published GPS coordinates
// and approximate map locations. Verify approximate locations before
// using this data for real emergency dispatch.
const HOSPITALS = [
  {
    name: 'DHQ Teaching Hospital Sargodha',
    lat: 32.08046,
    lng: 72.66442,
    specialties: ['general medicine', 'emergency medicine', 'surgery', 'cardiology', 'orthopedics']
  },
  {
    name: 'TB Hospital Sargodha',
    lat: 32.0820,
    lng: 72.6700,
    specialties: ['pulmonology', 'tuberculosis', 'chest diseases']
  },
  {
    name: 'CMH Sargodha',
    lat: 32.0903079,
    lng: 72.6472732,
    specialties: ['general medicine', 'surgery', 'orthopedics']
  },
  {
    name: 'PAF Hospital Sargodha',
    lat: 32.0826462,
    lng: 72.6882583,
    specialties: ['general medicine', 'surgery']
  },
  {
    name: 'Railway Hospital Sargodha',
    lat: 32.0824322,
    lng: 72.6743645,
    specialties: ['general medicine', 'surgery']
  },
  {
    name: 'Nawaz Sharif Institute of Cardiology',
    lat: 32.0830,
    lng: 72.6680,
    specialties: ['cardiology', 'cardiac surgery', 'heart diseases']
  },
  {
    name: 'Ashraf Hospital',
    lat: 32.058611,
    lng: 72.708750,
    specialties: ['general medicine', 'surgery']
  },
  {
    name: 'Central Hospital',
    lat: 32.079222,
    lng: 72.681250,
    specialties: ['general medicine', 'surgery', 'gynecology']
  },
  {
    name: 'Khatim-un-Nabiyeen Hospital',
    lat: 32.078639,
    lng: 72.694806,
    specialties: ['general medicine', 'cardiology']
  },
  {
    name: 'Mubarik Medical Complex',
    lat: 32.084556,
    lng: 72.692083,
    specialties: ['general medicine', 'cardiology', 'orthopedics', 'surgery', 'gynecology', 'pediatrics']
  },
  {
    name: 'Munir Hospital',
    lat: 32.084389,
    lng: 72.703833,
    specialties: ['general medicine', 'surgery']
  },
  {
    name: 'Niazi Medical Complex',
    lat: 32.080472,
    lng: 72.677139,
    specialties: ['general medicine', 'orthopedics', 'surgery', 'gynecology']
  },
  {
    name: 'Sadiq Hospital',
    lat: 32.082972,
    lng: 72.687139,
    specialties: ['general medicine', 'surgery', 'gynecology']
  },
  {
    name: 'Al Haram Medical Complex',
    lat: 32.0740,
    lng: 72.6870,
    specialties: ['general medicine', 'cardiology', 'gynecology', 'pediatrics', 'nephrology']
  },
  {
    name: 'Novocare International Hospital',
    lat: 32.0800,
    lng: 72.6890,
    specialties: ['cardiology', 'emergency care', 'gastroenterology', 'gynecology', 'nephrology', 'neurology', 'pediatrics', 'pulmonology']
  },
  {
    name: 'Sakina International Hospital',
    lat: 32.058068,
    lng: 72.7003866,
    specialties: ['gynecology', 'obstetrics', 'fertility', 'maternity care']
  },
  {
    name: 'Iftikhar Eye Clinic',
    lat: 32.269167,
    lng: 72.904222,
    specialties: ['ophthalmology', 'eye care']
  },
  {
    name: 'Rai Medical Complex',
    lat: 32.0770,
    lng: 72.6920,
    specialties: ['general medicine', 'general surgery', 'cardiology', 'gynecology', 'pediatrics', 'neurology', 'ent', 'ophthalmology']
  },
  {
    name: 'Fauji Foundation Hospital',
    lat: 32.0800,
    lng: 72.6900,
    specialties: ['general medicine', 'surgery', 'gynecology']
  },
  {
    name: 'Social Security Hospital',
    lat: 32.0650,
    lng: 72.6500,
    specialties: ['general medicine', 'surgery', 'orthopedics']
  },
  {
    name: 'THQ Hospital Bhalwal',
    lat: 32.2662,
    lng: 72.89996,
    specialties: ['general medicine', 'surgery', 'gynecology', 'pediatrics']
  },
  {
    name: 'THQ Hospital Sahiwal',
    lat: 31.97646,
    lng: 72.32815,
    specialties: ['general medicine', 'surgery', 'gynecology', 'pediatrics']
  },
  {
    name: 'THQ Hospital Shahpur',
    lat: 32.27131,
    lng: 72.47341,
    specialties: ['general medicine', 'surgery', 'gynecology', 'pediatrics']
  },
  {
    name: 'THQ Hospital Sillanwali',
    lat: 31.82001,
    lng: 72.53884,
    specialties: ['general medicine', 'surgery', 'gynecology', 'pediatrics']
  },
  {
    name: 'THQ Hospital Kot Momin',
    lat: 32.18452,
    lng: 73.02577,
    specialties: ['general medicine', 'surgery', 'gynecology', 'pediatrics']
  },
  {
    name: 'THQ Hospital Bhera',
    lat: 32.47701,
    lng: 72.91357,
    specialties: ['general medicine', 'surgery', 'gynecology', 'pediatrics']
  },
  {
    name: 'THQ Hospital Chak 90/SB',
    lat: 31.98495,
    lng: 72.83308,
    specialties: ['general medicine', 'surgery', 'gynecology', 'pediatrics']
  },
  {
    name: 'Sial Hospital',
    lat: 31.974972,
    lng: 72.329000,
    specialties: ['general medicine', 'surgery']
  },
  {
    name: 'New Mehar Medical Centre',
    lat: 31.819028,
    lng: 72.541806,
    specialties: ['general medicine', 'surgery']
  },
  {
    name: 'Naveed Hospital',
    lat: 32.265444,
    lng: 72.901278,
    specialties: ['general medicine', 'surgery']
  }
];

// Basic validation before inserting location data.
function validatePlaces(places, type) {
  for (const place of places) {
    if (
      !place.name ||
      !Number.isFinite(Number(place.lat)) ||
      !Number.isFinite(Number(place.lng))
    ) {
      throw new Error(`[seed] Invalid ${type} location: ${JSON.stringify(place)}`);
    }

    if (
      Number(place.lat) < -90 ||
      Number(place.lat) > 90 ||
      Number(place.lng) < -180 ||
      Number(place.lng) > 180
    ) {
      throw new Error(`[seed] Invalid coordinates for ${place.name}`);
    }
  }
}

// Remove OSM-only fields and normalize coordinates.
function cleanPlaces(places) {
  return places.map(({ osmId, ...place }) => ({
    ...place,
    lat: Number(place.lat),
    lng: Number(place.lng)
  }));
}

async function seed({ reset = false } = {}) {
  const osm = loadOsm();

  const stationData =
    osm?.stations?.length > 0 ? osm.stations : STATIONS;

  const hospitalData = HOSPITALS;

  const stationsToInsert = cleanPlaces(stationData);
  const hospitalsToInsert = cleanPlaces(hospitalData);

  validatePlaces(stationsToInsert, 'station');
  validatePlaces(hospitalsToInsert, 'hospital');

  console.log(
    `[seed] Stations: ${
      stationData === STATIONS ? 'demo fallback' : 'OpenStreetMap'
    }`
  );

  console.log(
    `[seed] Hospitals: ${
      hospitalData === HOSPITALS ? 'built-in hospital list' : 'OpenStreetMap'
    }`
  );

  // Delete existing location data only when reset is explicitly enabled.
  if (reset) {
    await Promise.all([
      Station.deleteMany({}),
      Ambulance.deleteMany({}),
      Hospital.deleteMany({})
    ]);

    console.log('[seed] Existing station, ambulance and hospital data deleted.');
  }

  // Insert stations and simulated ambulances.
  if ((await Station.countDocuments()) === 0) {
    const stations = await Station.insertMany(stationsToInsert);

    const ambulances = [];
    let number = 1;

    for (const station of stations) {
      // These are demo ambulance records, not real-time Rescue 1122 vehicles.
      for (let i = 0; i < 2; i++) {
        ambulances.push({
          callSign: `DEMO-AMB-${String(number++).padStart(2, '0')}`,
          stationId: station._id,
          lat: station.lat,
          lng: station.lng,
          crew: ['Driver', 'Paramedic']
        });
      }
    }

    await Ambulance.insertMany(ambulances);

    console.log(
      `[seed] Inserted ${stations.length} stations and ${ambulances.length} demo ambulances.`
    );
  } else {
    console.log('[seed] Stations already exist. Skipping station insertion.');
  }

  // Insert hospitals.
 // Replace existing hospitals with the updated hospital list.
await Hospital.deleteMany({});

await Hospital.insertMany(hospitalsToInsert);

console.log(`[seed] Successfully inserted ${hospitalsToInsert.length} hospitals.`);

  // Create demo users if they do not already exist.
  if ((await User.countDocuments()) === 0) {
    const dispatcherPassword = process.env.DISPATCHER_PASSWORD || 'dispatch123';
    const adminPassword = process.env.ADMIN_PASSWORD || 'admin123';

    await User.create([
      {
        username: 'dispatcher',
        passwordHash: await bcrypt.hash(dispatcherPassword, 10),
        role: 'dispatcher',
        displayName: 'Demo Dispatcher'
      },
      {
        username: 'admin',
        passwordHash: await bcrypt.hash(adminPassword, 10),
        role: 'admin',
        displayName: 'Demo Admin'
      }
    ]);

    console.log('[seed] Demo dispatcher and admin users created.');
    console.log('[seed] Change demo passwords before deployment.');
  } else {
    console.log('[seed] Users already exist. Skipping user creation.');
  }

  console.log('[seed] Database seeding completed.');
}

module.exports = { seed };

// Run using: npm run seed
if (require.main === module) {
  const db = require('./db');

  db.connect()
    .then(() => seed({ reset: true }))
    .then(() => db.disconnect())
    .catch(async (error) => {
      console.error('[seed] Error:', error);

      try {
        await db.disconnect();
      } catch (disconnectError) {
        console.error('[seed] Database disconnect error:', disconnectError);
      }

      process.exit(1);
    });
}
