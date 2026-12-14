const crypto = require('crypto');
const config = require('../config');
const { settings } = require('../lib/settings');
const { haversineM, flatten, unflatten } = require('../lib/geo');
const { getRoute } = require('../lib/routing');
const realtime = require('./realtime');
const { notifyStatus } = require('./webhook');
const {
  TRANSITIONS,
  TERMINAL,
  Incident,
  Station,
  Ambulance,
  Hospital,
  Dispatch,
  StatusEvent,
} = require('../models');

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ---------------------------------------------------------------- helpers

function computePriority(p) {
  const sev = p.ai && p.ai.severity;
  let level = sev === 'Severe' ? 1 : sev === 'Moderate' ? 2 : 3;
  if (p.consciousness === 'unconscious') level = 1;
  if ((p.victimCount || 1) >= 3) level = Math.max(1, level - 1);
  return `P${level}`;
}

function ambulanceSpeedMps(withMultiplier = true) {
  const mult = withMultiplier ? settings.speedMultiplier : 1;
  return ((config.ambulanceSpeedKmh * 1000) / 3600) * mult;
}

/** Validate + apply a status change, write the event log, push realtime + webhook. */
async function transition(incident, to, { actor = 'system', note, dispatchId, extra } = {}) {
  const from = incident.status;
  if (from === to) return incident;
  if (!TRANSITIONS[from] || !TRANSITIONS[from].includes(to)) {
    throw new ApiError(409, 'invalid_transition', `Cannot go from ${from} to ${to}`);
  }
  incident.status = to;
  await incident.save();
  const ev = await StatusEvent.create({ incidentId: incident._id, dispatchId, status: to, note, actor });
  const payload = { incidentId: String(incident._id), status: to, note, actor, at: ev.at, priority: incident.priority };
  realtime.toIncident(incident._id, 'incident:status', payload);
  notifyStatus(incident, to, { note, ...(extra || {}) });
  return incident;
}

/** Log something notable that is not a status change (e.g. escalation). */
async function logNote(incident, note, actor = 'system') {
  const ev = await StatusEvent.create({ incidentId: incident._id, status: incident.status, note, actor });
  realtime.toIncident(incident._id, 'incident:note', {
    incidentId: String(incident._id),
    status: incident.status,
    note,
    actor,
    at: ev.at,
  });
}

async function nearestStation(point, excludeIds = []) {
  const ex = new Set(excludeIds.map(String));
  const stations = (await Station.find()).filter((s) => !ex.has(String(s._id)));
  stations.sort((a, b) => haversineM(point, a) - haversineM(point, b));
  return stations[0] || null;
}

/** Available ambulances sorted by straight-line distance to the scene, with rough ETA. */
async function candidateAmbulances(incident, { excludeAmbulanceIds = [] } = {}) {
  const ex = new Set(excludeAmbulanceIds.map(String));
  const list = await Ambulance.find({ status: 'AVAILABLE' }).populate('stationId');
  return list
    .filter((a) => !ex.has(String(a._id)))
    .map((a) => {
      const distM = haversineM(a, incident.location) * 1.3;
      return {
        ambulanceId: a._id,
        callSign: a.callSign,
        station: a.stationId ? a.stationId.name : null,
        lat: a.lat,
        lng: a.lng,
        distanceKm: +(distM / 1000).toFixed(2),
        etaSeconds: Math.round(distM / ambulanceSpeedMps()),
      };
    })
    .sort((x, y) => x.distanceKm - y.distanceKm);
}

/** Nearest hospital with free beds; severe cases prefer a trauma-capable one. */

/**
 * Find hospitals ordered by straight-line distance from the incident.
 * Uses the current Hospital schema:
 * name, lat, lng, specialties.
 */
async function candidateHospitals(incident) {
  const all = await Hospital.find();

  const point = incident.location;

  if (
    typeof point?.lat !== 'number' ||
    typeof point?.lng !== 'number'
  ) {
    throw new Error('Valid incident location is required.');
  }

  return all
    .filter((hospital) =>
      Number.isFinite(hospital.lat) &&
      Number.isFinite(hospital.lng)
    )
    .map((hospital) => {
      const distM = haversineM(hospital, point);

      return {
        hospitalId: hospital._id,
        name: hospital.name,
        lat: hospital.lat,
        lng: hospital.lng,
        distanceKm: +(distM / 1000).toFixed(2),
        specialties: hospital.specialties || []
      };
    })
    .sort((a, b) => a.distanceKm - b.distanceKm);
}


// ---------------------------------------------------------------- intake

/**
 * Create an incident (called by MedResQ). Idempotent on `idempotencyKey`:
 * a retried request returns the same incident instead of creating a duplicate.
 */
async function createIncident(body, { idempotencyKey, actor = 'medresq' } = {}) {
  if (idempotencyKey) {
    const existing = await Incident.findOne({ idempotencyKey }).select('+trackingToken');
    if (existing) return { incident: existing, created: false, trackingToken: existing.trackingToken };
  }
  const loc = body.location || {};
  if (typeof loc.lat !== 'number' || typeof loc.lng !== 'number') {
    throw new ApiError(400, 'validation', 'location.lat and location.lng (numbers) are required');
  }
  if (Math.abs(loc.lat) > 90 || Math.abs(loc.lng) > 180) {
    throw new ApiError(400, 'validation', 'location out of range');
  }

  const station = await nearestStation(loc);
  const trackingToken = crypto.randomBytes(16).toString('hex');
  const incident = await Incident.create({
    externalId: body.externalId,
    idempotencyKey,
    trackingToken,
    reporter: body.reporter,
    location: loc,
    victimCount: body.victimCount || 1,
    consciousness: body.consciousness || 'unknown',
    ai: body.ai || {},
    media: body.media || {},
    priority: ['P1', 'P2', 'P3'].includes(body.priority) ? body.priority : computePriority(body),
    assignedStationId: station ? station._id : undefined,
    triedStationIds: station ? [station._id] : [],
    ackDeadline: new Date(Date.now() + settings.ackTimeoutSec * 1000),
  });
  await StatusEvent.create({ incidentId: incident._id, status: 'CREATED', actor });
  notifyStatus(incident, 'CREATED');

  await transition(incident, 'RECEIVED', { actor: 'system', note: 'Received by ResQ-Sim control center' });
  realtime.toDispatchers('incident:new', await detail(incident._id));

  if (settings.autoReject) {
    await rejectIncident(incident._id, { actor: 'simulator', note: 'Scenario: station rejected request' });
  } else if (settings.autoAssign) {
    // demo mode with no human dispatcher
    try {
      await acceptIncident(incident._id, { actor: 'simulator:auto' });
      await assignAmbulance(incident._id, {}, { actor: 'simulator:auto' });
    } catch (err) {
      await logNote(incident, `Auto-assign failed: ${err.message}`, 'simulator');
    }
  }
  return { incident: await Incident.findById(incident._id), created: true, trackingToken };
}

// ---------------------------------------------------------------- dispatcher actions

async function getOrThrow(id) {
  let inc = null;
  try {
    inc = await Incident.findById(id);
  } catch {
    /* invalid ObjectId */
  }
  if (!inc) throw new ApiError(404, 'not_found', 'Incident not found');
  return inc;
}

async function acceptIncident(id, { actor }) {
  const inc = await getOrThrow(id);
  await transition(inc, 'ACCEPTED', { actor, note: 'Dispatcher accepted the incident' });
  inc.ackDeadline = undefined;
  await inc.save();
  return inc;
}

async function rejectIncident(id, { actor, note }) {
  const inc = await getOrThrow(id);
  await transition(inc, 'REJECTED', { actor, note: note || 'Rejected by dispatcher' });
  inc.ackDeadline = undefined;
  await inc.save();
  return inc;
}

function assertCan(inc, to) {
  if (!TRANSITIONS[inc.status] || !TRANSITIONS[inc.status].includes(to)) {
    throw new ApiError(409, 'invalid_transition', `Cannot go from ${inc.status} to ${to}`);
  }
}

async function falseAlarm(id, { actor }) {
  const inc = await getOrThrow(id);
  assertCan(inc, 'FALSE_ALARM');
  await abortActiveDispatch(inc, 'False alarm');
  await transition(inc, 'FALSE_ALARM', { actor, note: 'Marked as false alarm' });
  return inc;
}

async function cancelIncident(id, { actor }) {
  const inc = await getOrThrow(id);
  assertCan(inc, 'CANCELLED');
  await abortActiveDispatch(inc, 'Cancelled');
  await transition(inc, 'CANCELLED', { actor, note: 'Cancelled by reporter/dispatcher' });
  inc.ackDeadline = undefined;
  await inc.save();
  return inc;
}

async function abortActiveDispatch(inc, reason) {
  const d = await Dispatch.findOne({ incidentId: inc._id, active: true });
  if (!d) return;
  d.active = false;
  d.phase = 'ABORTED';
  await d.save();
  await Ambulance.findByIdAndUpdate(d.ambulanceId, { status: 'AVAILABLE', currentDispatchId: null });
  realtime.toIncident(inc._id, 'dispatch:ended', { incidentId: String(inc._id), dispatchId: String(d._id), reason });
}

/**
 * Assign an ambulance (and hospital) to an accepted/reassigned incident.
 * If ambulanceId / hospitalId are omitted the nearest suitable ones are chosen.
 */
async function assignAmbulance(id, { ambulanceId, hospitalId, excludeAmbulanceIds = [] } = {}, { actor }) {
  const inc = await getOrThrow(id);
  if (!['ACCEPTED', 'REASSIGNED'].includes(inc.status)) {
    throw new ApiError(409, 'invalid_transition', `Incident is ${inc.status}; it must be ACCEPTED or REASSIGNED to assign`);
  }

  let amb;
  if (ambulanceId) {
    amb = await Ambulance.findById(ambulanceId);
    if (!amb) throw new ApiError(404, 'not_found', 'Ambulance not found');
    if (amb.status !== 'AVAILABLE') throw new ApiError(409, 'ambulance_unavailable', `${amb.callSign} is ${amb.status}`);
  } else {
    const cands = await candidateAmbulances(inc, { excludeAmbulanceIds });
    if (!cands.length) throw new ApiError(409, 'no_ambulance', 'No ambulance is currently available');
    amb = await Ambulance.findById(cands[0].ambulanceId);
  }

  let hospital = null;
  if (hospitalId) {
    hospital = await Hospital.findById(hospitalId);
    if (!hospital) throw new ApiError(404, 'not_found', 'Hospital not found');
  } else {
    const hs = await candidateHospitals(inc);
    if (hs.length) hospital = await Hospital.findById(hs[0].hospitalId);
  }

  const route = await getRoute({ lat: amb.lat, lng: amb.lng }, inc.location);
  const predicted = Math.round(route.distanceM / ambulanceSpeedMps());

  const dispatch = await Dispatch.create({
    incidentId: inc._id,
    ambulanceId: amb._id,
    hospitalId: hospital ? hospital._id : undefined,
    phase: 'TO_SCENE',
    route: { coords: flatten(route.points), distanceM: route.distanceM, durationS: route.durationS, source: route.source },
    progressM: 0,
    etaSeconds: predicted,
    predictedEtaSeconds: predicted,
    dwellRemainingS: 3, // crew mobilisation time before the ambulance starts moving
    assignedBy: actor,
  });

  amb.status = 'BUSY';
  amb.currentDispatchId = dispatch._id;
  await amb.save();

  await transition(inc, 'AMBULANCE_ASSIGNED', {
    actor,
    dispatchId: dispatch._id,
    note: `${amb.callSign} assigned${hospital ? `, destination ${hospital.name}` : ''}`,
    extra: {
      ambulance: { callSign: amb.callSign },
      etaSeconds: predicted,
      hospital: hospital ? { name: hospital.name } : null,
    },
  });
  realtime.toIncident(inc._id, 'dispatch:assigned', {
    incidentId: String(inc._id),
    dispatchId: String(dispatch._id),
    callSign: amb.callSign,
    etaSeconds: predicted,
    route: route.points,
    routeSource: route.source,
    leg: 'TO_SCENE',
    phase: 'TO_SCENE',
    status: inc.status,
    hospital: hospital ? { id: hospital._id, name: hospital.name, lat: hospital.lat, lng: hospital.lng } : null,
  });
  return { incident: inc, dispatch };
}

// ---------------------------------------------------------------- read models

async function detail(id) {
  const inc = await Incident.findById(id).lean();
  if (!inc) return null;
  const [dispatch, events] = await Promise.all([
    Dispatch.findOne({ incidentId: inc._id }).sort({ createdAt: -1 }).populate('ambulanceId').populate('hospitalId').lean(),
    StatusEvent.find({ incidentId: inc._id }).sort({ at: 1 }).lean(),
  ]);
  let d = null;
  if (dispatch) {
    const amb = dispatch.ambulanceId;
    const hosp = dispatch.hospitalId;
    d = {
      id: dispatch._id,
      active: dispatch.active,
      phase: dispatch.phase,
      etaSeconds: dispatch.etaSeconds,
      predictedEtaSeconds: dispatch.predictedEtaSeconds,
      progressM: Math.round(dispatch.progressM),
      route: dispatch.route && unflatten(dispatch.route.coords || []),
      routeSource: dispatch.route && dispatch.route.source,
      ambulance: amb && { id: amb._id, callSign: amb.callSign, lat: amb.lat, lng: amb.lng, heading: amb.heading, status: amb.status },
      hospital: hosp && { id: hosp._id, name: hosp.name, lat: hosp.lat, lng: hosp.lng },
      emailNotification: dispatch.emailNotification || { status: 'skipped' },
      scenario: dispatch.scenario,
    };
  }
  delete inc.trackingToken;
  return { ...inc, dispatch: d, events };
}

module.exports = {
  ApiError,
  TERMINAL,
  transition,
  logNote,
  computePriority,
  ambulanceSpeedMps,
  nearestStation,
  candidateAmbulances,
  candidateHospitals,
  createIncident,
  acceptIncident,
  rejectIncident,
  falseAlarm,
  cancelIncident,
  assignAmbulance,
  abortActiveDispatch,
  detail,
  getOrThrow,
};
