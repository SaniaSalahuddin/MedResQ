require('dotenv').config();

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

module.exports = {
  port: num(process.env.PORT, 5001),
  // Use "memory" to run with an in-memory MongoDB (no install needed, data is lost on restart)
  mongoUri: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/medresq',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',

  // MedResQ -> ResQ-Sim authentication (API key) and ResQ-Sim -> MedResQ webhook signing
  medresqApiKey: process.env.MEDRESQ_API_KEY || 'medresq-dev-key',
  webhookUrl: process.env.MEDRESQ_WEBHOOK_URL || '', // e.g. http://localhost:5000/medresq/webhooks/status
  webhookSecret: process.env.WEBHOOK_SECRET || 'medresq-webhook-secret',

  // Routing (OSRM public demo server; falls back to straight line if unreachable)
  osrmUrl: process.env.OSRM_URL || 'https://router.project-osrm.org',
  osrmTimeoutMs: num(process.env.OSRM_TIMEOUT_MS, 4000),

  // Simulation
  tickMs: num(process.env.SIM_TICK_MS, 1000),
  speedMultiplier: num(process.env.SIM_SPEED_MULTIPLIER, 1), // 5 = demo runs 5x faster
  ambulanceSpeedKmh: num(process.env.AMBULANCE_SPEED_KMH, 50),
  speedJitter: num(process.env.SIM_SPEED_JITTER, 0.15), // +/-15% random speed variation
  sceneDwellSec: num(process.env.SCENE_DWELL_SEC, 20), // time spent loading patient at scene
  hospitalDwellSec: num(process.env.HOSPITAL_DWELL_SEC, 15),
  ackTimeoutSec: num(process.env.ACK_TIMEOUT_SEC, 60), // escalate if nobody accepts
  autoAssign: process.env.AUTO_ASSIGN === 'true',
};
