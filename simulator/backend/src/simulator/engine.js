const config = require('../config');
const { settings } = require('../lib/settings');
const { pointAlong, polylineLengthM, flatten, unflatten } = require('../lib/geo');
const { getRoute } = require('../lib/routing');
const realtime = require('../services/realtime');
const svc = require('../services/incidentService');
const { Incident, Ambulance, Hospital, Dispatch } = require('../models');

let timer = null;
let running = false;
let last = Date.now();
const jitter = new Map(); // dispatchId -> smoothed random speed factor

function jitterFactor(dispatchId) {
  const prev = jitter.get(dispatchId) ?? 1;
  // smooth random walk so the speed changes gradually instead of flickering
  const target = 1 + (Math.random() * 2 - 1) * config.speedJitter;
  const next = prev * 0.8 + target * 0.2;
  jitter.set(dispatchId, next);
  return next;
}

async function tick() {
  if (running) return; // never overlap ticks
  running = true;
  const now = Date.now();
  const dt = (now - last) / 1000;
  last = now;
  try {
    await checkAckTimeouts();
    const dispatches = await Dispatch.find({ active: true });
    for (const d of dispatches) {
      try {
        await stepDispatch(d, dt);
      } catch (err) {
        console.error('[sim] dispatch step failed:', d._id.toString(), err.message);
      }
    }
  } finally {
    running = false;
  }
}

async function stepDispatch(d, dt) {
  const [inc, amb] = await Promise.all([Incident.findById(d.incidentId), Ambulance.findById(d.ambulanceId)]);
  if (!inc || !amb) return;

  // ---- crew mobilisation after assignment
  if (inc.status === 'AMBULANCE_ASSIGNED') {
    d.dwellRemainingS -= dt;
    if (d.dwellRemainingS <= 0) {
      await svc.transition(inc, 'EN_ROUTE_TO_SCENE', { actor: 'simulator', dispatchId: d._id, note: `${amb.callSign} departed` });
    }
    await d.save();
    return;
  }

  // ---- waiting at scene / hospital
  if (d.phase === 'AT_SCENE' || d.phase === 'AT_HOSPITAL') {
    d.dwellRemainingS -= dt;
    emitPosition(inc, d, amb);
    if (d.dwellRemainingS <= 0) {
      if (d.phase === 'AT_SCENE') await startTransport(inc, d, amb);
      else await completeAtHospital(inc, d, amb);
    } else {
      await d.save();
    }
    return;
  }

  // ---- moving
  if (inc.status === 'EN_ROUTE_TO_SCENE' || inc.status === 'TRANSPORTING') {
    const speed = svc.ambulanceSpeedMps() * d.scenario.delayFactor * jitterFactor(String(d._id));
    d.progressM += speed * dt;
    const total = d.route.distanceM || 1;
    const along = Math.min(d.progressM, total);

    // map progress (metres along polyline) -> position. OSRM distance and our haversine length can differ
    // slightly, so scale by the ratio of polyline length to reported distance.
    const pts = unflatten(d.route.coords);
    const pos = pointAlong(pts, (along / total) * (polylineLengthM(pts) || 1));
    amb.lat = pos.lat;
    amb.lng = pos.lng;
    amb.heading = pos.heading;

    const remaining = Math.max(total - d.progressM, 0);
    d.etaSeconds = Math.round(remaining / (svc.ambulanceSpeedMps() * d.scenario.delayFactor));

    // scenario: breakdown while heading to the scene
    const pct = d.scenario.breakdownAtPct;
    if (pct != null && inc.status === 'EN_ROUTE_TO_SCENE' && d.progressM / total >= pct) {
      await amb.save();
      return handleBreakdown(inc, d, amb);
    }

    if (d.progressM >= total) {
      d.progressM = total;
      d.etaSeconds = 0;
      await amb.save();
      if (inc.status === 'EN_ROUTE_TO_SCENE') {
        d.phase = 'AT_SCENE';
        d.dwellRemainingS = config.sceneDwellSec;
        await d.save();
        await svc.transition(inc, 'ARRIVED_AT_SCENE', { actor: 'simulator', dispatchId: d._id, note: `${amb.callSign} arrived at scene` });
      } else {
        d.phase = 'AT_HOSPITAL';
        d.dwellRemainingS = config.hospitalDwellSec;
        await d.save();
        await svc.transition(inc, 'ARRIVED_AT_HOSPITAL', { actor: 'simulator', dispatchId: d._id, note: `${amb.callSign} arrived at hospital` });
        if (d.hospitalId) {
          await Hospital.updateOne(
            { _id: d.hospitalId, availableBeds: { $gt: 0 } },
            { $inc: { availableBeds: -Math.min(inc.victimCount || 1, 1) } }
          );
        }
      }
      emitPosition(inc, d, amb);
      return;
    }
    await Promise.all([amb.save(), d.save()]);
    emitPosition(inc, d, amb);
  }
}

function emitPosition(inc, d, amb) {
  realtime.toIncident(inc._id, 'ambulance:position', {
    incidentId: String(inc._id),
    dispatchId: String(d._id),
    callSign: amb.callSign,
    lat: amb.lat,
    lng: amb.lng,
    heading: amb.heading,
    phase: d.phase,
    status: inc.status,
    etaSeconds: d.etaSeconds,
    dwellRemainingS: Math.max(Math.round(d.dwellRemainingS), 0),
    progressPct: Math.round((d.progressM / (d.route.distanceM || 1)) * 100),
    at: new Date().toISOString(),
  });
}

async function startTransport(inc, d, amb) {
  const hospital = d.hospitalId ? await Hospital.findById(d.hospitalId) : null;
  if (!hospital) {
    // no destination known: finish the call at the scene
    d.phase = 'DONE';
    d.active = false;
    await d.save();
    amb.status = 'AVAILABLE';
    amb.currentDispatchId = null;
    await amb.save();
    await svc.logNote(inc, 'No hospital destination; ending call at scene');
    return;
  }
  const route = await getRoute({ lat: amb.lat, lng: amb.lng }, { lat: hospital.lat, lng: hospital.lng });
  d.route = { coords: flatten(route.points), distanceM: route.distanceM, durationS: route.durationS, source: route.source };
  d.progressM = 0;
  d.phase = 'TO_HOSPITAL';
  d.etaSeconds = Math.round(route.distanceM / svc.ambulanceSpeedMps());
  await amb.save();
  await d.save();
  await svc.transition(inc, 'TRANSPORTING', {
    actor: 'simulator',
    dispatchId: d._id,
    note: `${amb.callSign} transporting patient to ${hospital.name}`,
    extra: { etaSeconds: d.etaSeconds, hospital: { name: hospital.name } },
  });
  // hospital gets the AI report before the patient arrives
  realtime.toDispatchers('hospital:prearrival', {
    hospitalId: String(hospital._id),
    hospitalName: hospital.name,
    incident: await svc.detail(inc._id),
    etaSeconds: d.etaSeconds,
  });
  realtime.toIncident(inc._id, 'dispatch:assigned', {
    incidentId: String(inc._id),
    dispatchId: String(d._id),
    callSign: amb.callSign,
    etaSeconds: d.etaSeconds,
    route: route.points,
    routeSource: route.source,
    leg: 'TO_HOSPITAL',
    phase: 'TO_HOSPITAL',
    status: inc.status,
    hospital: { id: hospital._id, name: hospital.name, lat: hospital.lat, lng: hospital.lng },
  });
  emitPosition(inc, d, amb);
}

async function completeAtHospital(inc, d, amb) {
  d.phase = 'DONE';
  d.active = false;
  await d.save();
  amb.status = 'AVAILABLE';
  amb.currentDispatchId = null;
  await amb.save();
  jitter.delete(String(d._id));
  await svc.transition(inc, 'COMPLETED', { actor: 'simulator', dispatchId: d._id, note: 'Patient handed over; incident closed' });
  realtime.toIncident(inc._id, 'dispatch:ended', { incidentId: String(inc._id), dispatchId: String(d._id), reason: 'Completed' });
}

/** Scenario: ambulance breaks down on the way to the scene -> reassign the next nearest one. */
async function handleBreakdown(inc, d, amb) {
  d.active = false;
  d.phase = 'ABORTED';
  await d.save();
  amb.status = 'BROKEN_DOWN';
  amb.currentDispatchId = null;
  await amb.save();
  jitter.delete(String(d._id));
  await svc.transition(inc, 'REASSIGNED', { actor: 'simulator', dispatchId: d._id, note: `${amb.callSign} broke down; finding replacement` });
  realtime.toIncident(inc._id, 'dispatch:ended', { incidentId: String(inc._id), dispatchId: String(d._id), reason: 'Breakdown' });
  try {
    await svc.assignAmbulance(inc._id, { excludeAmbulanceIds: [amb._id] }, { actor: 'simulator:reassign' });
  } catch (err) {
    await svc.logNote(inc, `Auto-reassign failed (${err.message}); dispatcher must assign manually`, 'simulator');
  }
}

/** Escalation: if nobody accepts within ackTimeout, hand the request to the next-nearest station. */
async function checkAckTimeouts() {
  const overdue = await Incident.find({ status: 'RECEIVED', ackDeadline: { $lte: new Date() } });
  for (const inc of overdue) {
    const next = await svc.nearestStation(inc.location, inc.triedStationIds);
    if (!next) {
      inc.ackDeadline = undefined;
      await svc.transition(inc, 'TIMED_OUT', { actor: 'simulator', note: 'No station accepted the request in time' });
      continue;
    }
    inc.triedStationIds.push(next._id);
    inc.assignedStationId = next._id;
    inc.escalations += 1;
    inc.ackDeadline = new Date(Date.now() + settings.ackTimeoutSec * 1000);
    await inc.save();
    await svc.logNote(inc, `No acknowledgment; escalated to ${next.name}`, 'simulator');
    realtime.toDispatchers('incident:escalated', { incidentId: String(inc._id), station: next.name });
  }
}

// ---------------------------------------------------------------- scenario controls

async function applyScenario(dispatchId, { action, factor, atPct }) {
  const d = await Dispatch.findById(dispatchId);
  if (!d || !d.active) throw new svc.ApiError(404, 'not_found', 'Active dispatch not found');
  if (action === 'traffic') {
    const f = Number(factor ?? 0.5);
    if (!(f > 0 && f <= 2)) throw new svc.ApiError(400, 'validation', 'factor must be >0 and <=2');
    d.scenario.delayFactor = f;
  } else if (action === 'breakdown') {
    if (d.phase !== 'TO_SCENE') throw new svc.ApiError(409, 'invalid_scenario', 'Breakdown can only be triggered while heading to the scene');
    const p = Number(atPct ?? 0);
    d.scenario.breakdownAtPct = p >= 0 && p <= 1 ? p : 0;
  } else if (action === 'clear') {
    d.scenario.delayFactor = 1;
    d.scenario.breakdownAtPct = null;
  } else {
    throw new svc.ApiError(400, 'validation', 'action must be traffic | breakdown | clear');
  }
  d.markModified('scenario');
  await d.save();
  await svc.logNote(await Incident.findById(d.incidentId), `Scenario applied: ${action}`, 'simulator');
  return d;
}

function start() {
  if (timer) return;
  last = Date.now();
  timer = setInterval(() => tick().catch((e) => console.error('[sim] tick error', e)), config.tickMs);
  console.log(`[sim] ambulance simulator running (tick ${config.tickMs}ms)`);
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

async function repairStaleCompletedDispatches() {
  const stale = await Dispatch.find({ phase: 'TO_HOSPITAL' }).populate('hospitalId').populate('ambulanceId');
  let repaired = 0;
  for (const d of stale) {
    const inc = await Incident.findById(d.incidentId);
    if (!inc || inc.status !== 'COMPLETED') continue;
    d.phase = 'DONE';
    d.active = false;
    d.progressM = d.route?.distanceM || d.progressM;
    d.etaSeconds = 0;
    await d.save();
    if (d.ambulanceId) {
      const amb = d.ambulanceId;
      amb.status = 'AVAILABLE';
      amb.currentDispatchId = null;
      if (d.hospitalId) {
        amb.lat = d.hospitalId.lat;
        amb.lng = d.hospitalId.lng;
      }
      await amb.save();
    }
    repaired++;
  }
  if (repaired) console.log(`[sim] repaired ${repaired} stale completed transport dispatch(es)`);
}

module.exports = { start, stop, tick, applyScenario, repairStaleCompletedDispatches };
