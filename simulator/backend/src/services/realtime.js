const { Server } = require('socket.io');
const config = require('../config');
const { verifyJwt, timingSafeEqualStr } = require('../lib/auth');

let io = null;

/**
 * Rooms:
 *   dispatchers        every dispatcher/admin (JWT) gets all incidents + positions
 *   incident:<id>      reporter / MedResQ tracking one incident
 *
 * Client auth (socket.handshake.auth):
 *   { token }                         dispatcher JWT
 *   { apiKey }                        MedResQ backend
 *   { incidentId, trackingToken }     reporter's phone (token comes from POST /incidents response)
 */
function init(httpServer) {
  io = new Server(httpServer, { cors: { origin: '*' } });

  io.use((socket, next) => {
    const a = socket.handshake.auth || {};
    const payload = a.token ? verifyJwt(a.token) : null;
    if (payload) {
      socket.data.role = payload.role;
      return next();
    }
    if (a.apiKey && timingSafeEqualStr(a.apiKey, config.medresqApiKey)) {
      socket.data.role = 'medresq';
      return next();
    }
    if (a.incidentId && a.trackingToken) {
      socket.data.role = 'reporter';
      socket.data.pending = { incidentId: String(a.incidentId), trackingToken: String(a.trackingToken) };
      return next();
    }
    return next(new Error('unauthorized'));
  });

  io.on('connection', async (socket) => {
    const { role } = socket.data;
    if (role === 'dispatcher' || role === 'admin') socket.join('dispatchers');

    if (role === 'reporter') {
      // verify the tracking token against the incident before joining its room
      const { Incident } = require('../models');
      const { incidentId, trackingToken } = socket.data.pending;
      try {
        const inc = await Incident.findById(incidentId).select('+trackingToken');
        if (inc && timingSafeEqualStr(inc.trackingToken, trackingToken)) {
          socket.join(`incident:${incidentId}`);
          socket.emit('subscribed', { incidentId });
        } else {
          socket.emit('error', { message: 'invalid tracking token' });
          socket.disconnect(true);
        }
      } catch {
        socket.disconnect(true);
      }
      return;
    }

    // dispatcher / medresq may subscribe to specific incidents
    socket.on('subscribe', ({ incidentId } = {}) => {
      if (incidentId) socket.join(`incident:${incidentId}`);
    });
  });

  return io;
}

function toIncident(incidentId, event, payload) {
  if (!io) return;
  io.to(`incident:${incidentId}`).to('dispatchers').emit(event, payload);
}

function toDispatchers(event, payload) {
  if (!io) return;
  io.to('dispatchers').emit(event, payload);
}

function close() {
  if (io) io.close();
}

module.exports = { init, toIncident, toDispatchers, close };
