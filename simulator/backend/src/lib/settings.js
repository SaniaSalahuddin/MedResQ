const config = require('../config');

// Runtime-adjustable knobs (demo control panel + failure injection). In-memory only.
const settings = {
  autoAssign: config.autoAssign, // dispatcher-less demo mode
  autoReject: false, // scenario: station rejects every new request
  speedMultiplier: config.speedMultiplier,
  ackTimeoutSec: config.ackTimeoutSec,
  webhookFailureRate: 0, // 0..1, simulates MedResQ being unreachable
  webhookMaxAttempts: 5,
  webhookBaseDelayMs: 1000,
};

const VALIDATORS = {
  autoAssign: (v) => typeof v === 'boolean',
  autoReject: (v) => typeof v === 'boolean',
  speedMultiplier: (v) => typeof v === 'number' && v > 0 && v <= 50,
  ackTimeoutSec: (v) => typeof v === 'number' && v >= 1 && v <= 3600,
  webhookFailureRate: (v) => typeof v === 'number' && v >= 0 && v <= 1,
  webhookMaxAttempts: (v) => Number.isInteger(v) && v >= 1 && v <= 10,
  webhookBaseDelayMs: (v) => typeof v === 'number' && v >= 0 && v <= 60000,
};

function update(patch) {
  const errors = [];
  for (const [k, v] of Object.entries(patch || {})) {
    if (!VALIDATORS[k]) errors.push(`unknown setting: ${k}`);
    else if (!VALIDATORS[k](v)) errors.push(`invalid value for ${k}`);
  }
  if (errors.length) return { ok: false, errors };
  Object.assign(settings, patch);
  return { ok: true, settings: { ...settings } };
}

module.exports = { settings, update };
