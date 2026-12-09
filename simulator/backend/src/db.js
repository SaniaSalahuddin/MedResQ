const mongoose = require('mongoose');
const config = require('./config');

let memoryServer = null;

async function connect() {
  let uri = config.mongoUri;
  if (uri === 'memory') {
    // Dev convenience only: no MongoDB install needed, but NOTHING IS SAVED after a restart.
    const { MongoMemoryServer } = require('mongodb-memory-server');
    memoryServer = await MongoMemoryServer.create();
    uri = memoryServer.getUri('medresq');
    console.warn('='.repeat(70));
    console.warn('[db] WARNING: MONGO_URI=memory -> temporary in-memory database.');
    console.warn('[db] Incidents are LOST when the simulator stops. Set MONGO_URI to a real MongoDB in .env');
    console.warn('='.repeat(70));
  }
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  } catch (err) {
    console.error('='.repeat(70));
    console.error(`[db] Could not connect to MongoDB at ${uri}`);
    console.error('[db] Is MongoDB running? On Mac: brew services start mongodb-community');
    console.error('[db] Or set MONGO_URI in simulator/backend/.env to your MongoDB Atlas address.');
    console.error('='.repeat(70));
    throw err;
  }
  const c = mongoose.connection;
  console.log(`[db] connected to MongoDB database "${c.name}" on ${c.host}:${c.port}`);
  return c;
}

async function disconnect() {
  await mongoose.disconnect();
  if (memoryServer) await memoryServer.stop();
}

module.exports = { connect, disconnect };
