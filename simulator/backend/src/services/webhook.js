const config = require('../config');
const { settings } = require('../lib/settings');
const { signWebhook } = require('../lib/auth');
const { WebhookLog } = require('../models');

// One promise chain per incident so status updates arrive in order.
const chains = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Notify MedResQ of a status change.
 * - HMAC-signed (X-ResQ-Signature) so MedResQ can verify it really came from ResQ-Sim.
 * - Retries with exponential backoff; after the last attempt it is "dead-lettered"
 *   (kept in the WebhookLog collection for inspection / manual replay).
 * Returns a promise that resolves when delivery finishes (callers normally don't await).
 */
function notifyStatus(incident, status, extra = {}) {
  if (!config.webhookUrl) return Promise.resolve();
  const key = String(incident._id);
  const prev = chains.get(key) || Promise.resolve();
  const next = prev.then(() => deliver(incident, status, extra)).catch(() => {});
  chains.set(key, next);
  next.finally(() => {
    if (chains.get(key) === next) chains.delete(key);
  });
  return next;
}

async function deliver(incident, status, extra) {
  const payload = {
    event: 'incident.status_changed',
    incidentId: String(incident._id),
    externalId: incident.externalId || null,
    status,
    priority: incident.priority,
    simulated: true,
    occurredAt: new Date().toISOString(),
    ...extra,
  };
  const log = await WebhookLog.create({ incidentId: incident._id, status, payload });
  const body = JSON.stringify(payload);

  for (let attempt = 1; attempt <= settings.webhookMaxAttempts; attempt++) {
    log.attempts = attempt;
    try {
      // failure injection for the evaluation chapter
      if (Math.random() < settings.webhookFailureRate) throw new Error('injected failure');
      const ts = Math.floor(Date.now() / 1000).toString();
      const res = await fetch(config.webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-ResQ-Timestamp': ts,
          'X-ResQ-Signature': signWebhook(body, ts),
          'X-ResQ-Event': payload.event,
        },
        body,
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      log.delivered = true;
      log.deliveredAt = new Date();
      log.lastError = undefined;
      await log.save();
      return;
    } catch (err) {
      log.lastError = err.message;
      await log.save();
      if (attempt < settings.webhookMaxAttempts) {
        await sleep(settings.webhookBaseDelayMs * 2 ** (attempt - 1));
      }
    }
  }
  log.deadLettered = true;
  await log.save();
  console.warn(`[webhook] dead-lettered ${status} for incident ${incident._id}: ${log.lastError}`);
}

module.exports = { notifyStatus };
