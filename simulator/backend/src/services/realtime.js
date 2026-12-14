const { Server } = require('socket.io');
const config = require('../config');
const { verifyJwt, timingSafeEqualStr } = require('../lib/auth');
const { unflatten } = require('../lib/geo');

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
      const { Incident, Dispatch } = require('../models');
      const { incidentId, trackingToken } = socket.data.pending;
      try {
        const inc = await Incident.findById(incidentId).select('+trackingToken');
        if (inc && timingSafeEqualStr(inc.trackingToken, trackingToken)) {
          socket.join(`incident:${incidentId}`);
          socket.emit('subscribed', { incidentId });
          socket.emit('incident:status', {
            incidentId: String(inc._id),
            status: inc.status,
            priority: inc.priority,
            at: new Date().toISOString(),
          });

          const dispatch = await Dispatch.findOne({ incidentId: inc._id }).sort({ createdAt: -1 })
            .populate('ambulanceId').populate('hospitalId');
          if (dispatch && dispatch.active) {
            const ambulance = dispatch.ambulanceId;
            const hospital = dispatch.hospitalId;
            const route = unflatten(dispatch.route?.coords || []);
            socket.emit('dispatch:assigned', {
              incidentId: String(inc._id),
              dispatchId: String(dispatch._id),
              callSign: ambulance?.callSign || dispatch.ambulanceId?.callSign || '',
              etaSeconds: dispatch.etaSeconds,
              route,
              routeSource: dispatch.route?.source,
              leg: dispatch.phase === 'TO_HOSPITAL' ? 'TO_HOSPITAL' : dispatch.phase === 'AT_SCENE' ? 'AT_SCENE' : 'TO_SCENE',
              phase: dispatch.phase,
              status: inc.status,
              hospital: hospital ? { id: hospital._id, name: hospital.name, lat: hospital.lat, lng: hospital.lng } : null,
            });
            if (ambulance) {
              socket.emit('ambulance:position', {
                incidentId: String(inc._id),
                dispatchId: String(dispatch._id),
                callSign: ambulance.callSign,
                lat: ambulance.lat,
                lng: ambulance.lng,
                heading: ambulance.heading,
                phase: dispatch.phase,
                status: inc.status,
                etaSeconds: dispatch.etaSeconds,
                dwellRemainingS: Math.max(Math.round(dispatch.dwellRemainingS || 0), 0),
                progressPct: Math.round((dispatch.progressM / (dispatch.route?.distanceM || 1)) * 100),
                at: new Date().toISOString(),
              });
            }
          }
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
