const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function signJwt(user) {
  return jwt.sign(
    { sub: String(user._id), username: user.username, role: user.role, name: user.displayName },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  );
}

function verifyJwt(token) {
  try {
    return jwt.verify(token, config.jwtSecret);
  } catch {
    return null;
  }
}

function bearer(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

/** Dashboard login required. Optionally restrict to roles. */
function requireJwt(...roles) {
  return (req, res, next) => {
    const payload = verifyJwt(bearer(req));
    if (!payload) return res.status(401).json({ error: 'unauthorized', message: 'Valid login token required' });
    if (roles.length && !roles.includes(payload.role)) {
      return res.status(403).json({ error: 'forbidden', message: 'Insufficient role' });
    }
    req.user = payload;
    next();
  };
}

/** MedResQ server-to-server auth via X-API-Key. */
function requireApiKey(req, res, next) {
  if (!timingSafeEqualStr(req.headers['x-api-key'], config.medresqApiKey)) {
    return res.status(401).json({ error: 'unauthorized', message: 'Valid X-API-Key required' });
  }
  req.client = 'medresq';
  next();
}

/** Either a dispatcher JWT or the MedResQ API key. */
function requireJwtOrApiKey(req, res, next) {
  const payload = verifyJwt(bearer(req));
  if (payload) {
    req.user = payload;
    return next();
  }
  if (timingSafeEqualStr(req.headers['x-api-key'], config.medresqApiKey)) {
    req.client = 'medresq';
    return next();
  }
  return res.status(401).json({ error: 'unauthorized', message: 'Login token or X-API-Key required' });
}

/** HMAC signature for outgoing webhooks: sha256 over `${timestamp}.${rawBody}` */
function signWebhook(rawBody, timestamp) {
  return 'sha256=' + crypto.createHmac('sha256', config.webhookSecret).update(`${timestamp}.${rawBody}`).digest('hex');
}

function actorOf(req) {
  if (req.user) return `dispatcher:${req.user.username}`;
  if (req.client) return req.client;
  return 'system';
}

module.exports = {
  signJwt,
  verifyJwt,
  requireJwt,
  requireApiKey,
  requireJwtOrApiKey,
  signWebhook,
  timingSafeEqualStr,
  actorOf,
};
