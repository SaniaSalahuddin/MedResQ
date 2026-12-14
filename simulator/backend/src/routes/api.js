const express = require('express');
const bcrypt = require('bcryptjs');
const { requireJwt, requireApiKey, requireJwtOrApiKey, signJwt, actorOf } = require('../lib/auth');
const settingsLib = require('../lib/settings');
const svc = require('../services/incidentService');
const engine = require('../simulator/engine');
const { seed } = require('../seed');
const realtime = require('../services/realtime');
const { Incident, Ambulance, Hospital, Station, User, Dispatch, StatusEvent, WebhookLog, TERMINAL } = require('../models');
const {
  sendHospitalNotification
} = require('../services/emailService');
const router = express.Router();

// ---------------------------------------------------------------- auth
router.post('/auth/login', async (req, res) => {
  const { username, password } = req.body || {};
  const user = username && (await User.findOne({ username: String(username) }));
  const ok = user && (await bcrypt.compare(String(password || ''), user.passwordHash));
  if (!ok) return res.status(401).json({ error: 'unauthorized', message: 'Wrong username or password' });
  res.json({ token: signJwt(user), user: { username: user.username, role: user.role, name: user.displayName } });
});

// ---------------------------------------------------------------- incidents
// MedResQ -> ResQ-Sim: submit a new incident. Send an `Idempotency-Key` header so retries don't duplicate.
router.post('/incidents', requireApiKey, async (req, res) => {
  const { incident, created, trackingToken } = await svc.createIncident(req.body || {}, {
    idempotencyKey: req.get('Idempotency-Key') || undefined,
  });
  res.status(created ? 201 : 200).json({
    id: incident._id,
    status: incident.status,
    priority: incident.priority,
    trackingToken,
    simulated: true,
    notice: 'ResQ-Sim is a simulation. For a real emergency call 1122.',
  });
});

router.get('/incidents', requireJwt(), async (req, res) => {
  const q = {};
  if (req.query.status) q.status = String(req.query.status);
  if (req.query.active === 'true') q.status = { $nin: TERMINAL };
  if (req.query.active === 'false') q.status = { $in: TERMINAL };
  const items = await Incident.find(q).sort({ createdAt: -1 }).limit(Math.min(Number(req.query.limit) || 100, 500)).lean();
  res.json({ items });
});

router.get('/incidents/:id', requireJwtOrApiKey, async (req, res) => {
  await svc.getOrThrow(req.params.id);
  res.json(await svc.detail(req.params.id));
});

router.get('/incidents/:id/candidates', requireJwt(), async (req, res) => {
  const inc = await svc.getOrThrow(req.params.id);
  res.json({
    ambulances: await svc.candidateAmbulances(inc),
    hospitals: await svc.candidateHospitals(inc),
  });
});

router.post('/incidents/:id/accept', requireJwt(), async (req, res) => {
  await svc.acceptIncident(req.params.id, { actor: actorOf(req) });
  res.json(await svc.detail(req.params.id));
});

router.post('/incidents/:id/reject', requireJwt(), async (req, res) => {
  await svc.rejectIncident(req.params.id, { actor: actorOf(req), note: req.body && req.body.reason });
  res.json(await svc.detail(req.params.id));
});

router.post('/incidents/:id/cancel', requireJwtOrApiKey, async (req, res) => {
  await svc.cancelIncident(req.params.id, { actor: actorOf(req) });
  res.json(await svc.detail(req.params.id));
});

router.post('/incidents/:id/false-alarm', requireJwt(), async (req, res) => {
  await svc.falseAlarm(req.params.id, { actor: actorOf(req) });
  res.json(await svc.detail(req.params.id));
});

// ---------------------------------------------------------------- dispatch
// Dispatcher assigns an ambulance. ambulanceId / hospitalId optional: omitted => nearest suitable.

router.post('/dispatches', requireJwt(), async (req, res, next) => {
  try {
    const { incidentId, ambulanceId, hospitalId } = req.body || {};

    if (!incidentId) {
      return res.status(400).json({
        error: 'validation',
        message: 'incidentId is required'
      });
    }

    // Assign ambulance and hospital
    const { dispatch } = await svc.assignAmbulance(
      incidentId,
      { ambulanceId, hospitalId },
      { actor: actorOf(req) }
    );

    // Get updated incident details
    const incident = await svc.detail(incidentId);

    const hospital = incident?.dispatch?.hospital;

    let notification = {
      channel: 'email',
      status: 'skipped'
    };

    // Send notification to configured email
    if (hospital) {
      try {
        const loc = incident.location || {};

        await sendHospitalNotification({
          hospitalName: hospital.name,
          incidentId: String(incident._id),

          emergencyType:
            incident.ai?.emergencyType ||
            incident.ai?.injuryType ||
            incident.ai?.woundType ||
            'Emergency incident',

          severity:
            incident.ai?.severity ||
            incident.priority ||
            'Not specified',

          location:
            loc.address ||
            loc.label ||
            'GPS coordinates attached',

          latitude: loc.lat,
          longitude: loc.lng
        });

        notification.status = 'sent';
        dispatch.emailNotification = {
          status: 'sent',
          recipient: process.env.HOSPITAL_NOTIFICATION_EMAIL,
          sentAt: new Date()
        };
        await dispatch.save();
        realtime.toIncident(incidentId, 'hospital:notification', {
          incidentId: String(incidentId),
          hospitalName: hospital.name,
          status: 'sent',
          recipient: process.env.HOSPITAL_NOTIFICATION_EMAIL
        });

      } catch (emailError) {
        notification.status = 'failed';
        notification.error = emailError.message;
        dispatch.emailNotification = { status: 'failed', error: emailError.message };
        await dispatch.save();
        realtime.toIncident(incidentId, 'hospital:notification', {
          incidentId: String(incidentId),
          hospitalName: hospital.name,
          status: 'failed',
          error: emailError.message
        });
      }
    }

    return res.status(201).json({
      id: dispatch._id,
      incident,
      notification
    });

  } catch (error) {
    next(error);
  }
});


// Demo control panel: traffic / breakdown / clear
router.post('/dispatches/:id/scenario', requireJwt(), async (req, res) => {
  const d = await engine.applyScenario(req.params.id, req.body || {});
  res.json({ id: d._id, scenario: d.scenario });
});

// ---------------------------------------------------------------- directories
router.get('/ambulances', requireJwt(), async (req, res) => {
  res.json({ items: await Ambulance.find().populate('stationId', 'name').lean() });
});
router.get('/hospitals', requireJwt(), async (req, res) => {
  res.json({ items: await Hospital.find().lean() });
});
router.get('/stations', requireJwt(), async (req, res) => {
  res.json({ items: await Station.find().lean() });
});

// ---------------------------------------------------------------- admin / evaluation
router.get('/admin/settings', requireJwt('admin'), (req, res) => res.json(settingsLib.settings));

router.patch('/admin/settings', requireJwt('admin'), (req, res) => {
  const r = settingsLib.update(req.body);
  if (!r.ok) return res.status(400).json({ error: 'validation', message: r.errors.join('; ') });
  res.json(r.settings);
});

// Inspect webhook deliveries (and dead-lettered ones) for debugging / the evaluation chapter
router.get('/admin/webhook-logs', requireJwt('admin'), async (req, res) => {
  const q = req.query.deadLettered === 'true' ? { deadLettered: true } : {};
  res.json({ items: await WebhookLog.find(q).sort({ createdAt: -1 }).limit(200).lean() });
});

router.post('/admin/reset', requireJwt('admin'), async (req, res) => {
  await Promise.all([
    Incident.deleteMany({}),
    Dispatch.deleteMany({}),
    StatusEvent.deleteMany({}),
    WebhookLog.deleteMany({}),
  ]);
  await seed({ reset: true });
  res.json({ ok: true });
});

/** Numbers for the evaluation chapter of the report. */
router.get('/metrics', requireJwt(), async (req, res) => {
  const incidents = await Incident.find().lean();
  const events = await StatusEvent.find().sort({ at: 1 }).lean();
  const byInc = new Map();
  for (const e of events) {
    if (!byInc.has(String(e.incidentId))) byInc.set(String(e.incidentId), {});
    const m = byInc.get(String(e.incidentId));
    if (!m[e.status]) m[e.status] = e.at; // first occurrence of each status
  }
  const secs = (a, b) => (a && b ? (new Date(b) - new Date(a)) / 1000 : null);
  const avg = (arr) => (arr.length ? +(arr.reduce((x, y) => x + y, 0) / arr.length).toFixed(2) : null);

  const receiveToAccept = [], acceptToAssign = [], totalToScene = [], totalToHospital = [], etaErrors = [];
  for (const inc of incidents) {
    const m = byInc.get(String(inc._id)) || {};
    const a = secs(m.RECEIVED, m.ACCEPTED);
    const b = secs(m.ACCEPTED, m.AMBULANCE_ASSIGNED);
    const c = secs(m.CREATED, m.ARRIVED_AT_SCENE);
    const d = secs(m.CREATED, m.ARRIVED_AT_HOSPITAL);
    if (a != null) receiveToAccept.push(a);
    if (b != null) acceptToAssign.push(b);
    if (c != null) totalToScene.push(c);
    if (d != null) totalToHospital.push(d);
  }
  const dispatches = await Dispatch.find({ phase: { $in: ['AT_SCENE', 'TO_HOSPITAL', 'AT_HOSPITAL', 'DONE'] } }).lean();
  for (const d of dispatches) {
    const m = byInc.get(String(d.incidentId)) || {};
    const actual = secs(m.EN_ROUTE_TO_SCENE, m.ARRIVED_AT_SCENE);
    if (actual != null && d.predictedEtaSeconds != null) {
      etaErrors.push(Math.abs(actual - d.predictedEtaSeconds));
    }
  }
  const logs = await WebhookLog.find().lean();
  const delivered = logs.filter((l) => l.delivered).length;

  const byStatus = {};
  for (const i of incidents) byStatus[i.status] = (byStatus[i.status] || 0) + 1;

  res.json({
    incidents: { total: incidents.length, byStatus },
    timingSeconds: {
      avgReceiveToAccept: avg(receiveToAccept),
      avgAcceptToAssign: avg(acceptToAssign),
      avgSubmitToArrivalAtScene: avg(totalToScene),
      avgSubmitToArrivalAtHospital: avg(totalToHospital),
    },
    etaAbsoluteErrorSeconds: { samples: etaErrors.length, mean: avg(etaErrors) },
    webhooks: {
      total: logs.length,
      delivered,
      deadLettered: logs.filter((l) => l.deadLettered).length,
      deliveryRatePct: logs.length ? +((delivered / logs.length) * 100).toFixed(1) : null,
      avgAttempts: avg(logs.map((l) => l.attempts)),
    },
    escalations: incidents.reduce((n, i) => n + (i.escalations || 0), 0),
  });
});

module.exports = router;
