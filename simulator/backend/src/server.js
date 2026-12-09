const http = require('http');
const config = require('./config');
const db = require('./db');
const { createApp } = require('./app');
const realtime = require('./services/realtime');
const engine = require('./simulator/engine');
const { seed } = require('./seed');

async function start() {
  await db.connect();
  await seed(); // only fills empty collections
  const server = http.createServer(createApp());
  realtime.init(server);
  engine.start();
  await new Promise((resolve) => server.listen(config.port, resolve));
  console.log(`[server] ResQ-Sim API on http://localhost:${config.port}  (SIMULATION - not a real emergency service)`);

  const shutdown = async () => {
    engine.stop();
    realtime.close();
    server.close();
    await db.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return { server, shutdown };
}

module.exports = { start };

if (require.main === module) {
  start().catch((err) => {
    console.error('Failed to start:', err);
    process.exit(1);
  });
}
