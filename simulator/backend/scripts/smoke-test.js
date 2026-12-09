/**
 * End-to-end smoke test. Plays a full incident against a running ResQ-Sim:
 *   report -> accept -> assign -> en route -> scene -> transport -> hospital -> completed
 * plus: idempotency, invalid transition, cancel, breakdown + reassignment.
 *
 * Usage:  npm run test:smoke            (server must already be running)
 *         BASE=http://localhost:5001 npm run test:smoke
 * For a fast run start the server with SIM_SPEED_MULTIPLIER=20 SCENE_DWELL_SEC=2 HOSPITAL_DWELL_SEC=2
 */
const { io } = require('socket.io-client');

const BASE = process.env.BASE || 'http://localhost:5001';
const API_KEY = process.env.MEDRESQ_API_KEY || 'medresq-dev-key';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name} ${extra}`);
  }
}

async function http(method, path, { body, token, key, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (key) h['X-API-Key'] = key;
  const res = await fetch(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, json };
}

async function waitForStatus(id, token, wanted, timeoutMs = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await http('GET', `/api/v1/incidents/${id}`, { token });
    if (r.json.status === wanted) return r.json;
    await sleep(500);
  }
  throw new Error(`timeout waiting for ${wanted}`);
}

const accident = (extra = {}) => ({
  externalId: 'MRQ-' + Math.random().toString(36).slice(2, 8),
  reporter: { name: 'Test Reporter', phone: '0300-0000000' },
  location: { lat: 32.0775, lng: 72.6805, address: 'Test road, Sargodha' },
  victimCount: 1,
  consciousness: 'conscious',
  ai: {
    woundType: 'laceration',
    severity: 'Severe',
    transcript: 'ایکسیڈنٹ ہو گیا ہے، خون بہت بہہ رہا ہے',
    entities: { injuryType: 'bleeding', reportedSeverity: 'high', panicIndicators: ['urgent tone'] },
  },
  ...extra,
});

(async () => {
  console.log(`Testing ${BASE}`);

  // ---- health + auth
  const health = await http('GET', '/health');
  check('health endpoint is up and says simulated', health.status === 200 && health.json.simulated === true);

  const bad = await http('POST', '/api/v1/incidents', { body: accident() });
  check('POST /incidents without API key -> 401', bad.status === 401);

  const login = await http('POST', '/api/v1/auth/login', { body: { username: 'dispatcher', password: 'dispatch123' } });
  check('dispatcher login works', login.status === 200 && !!login.json.token);
  const token = login.json.token;
  const adminLogin = await http('POST', '/api/v1/auth/login', { body: { username: 'admin', password: 'admin123' } });
  const adminToken = adminLogin.json.token;

  const noRole = await http('GET', '/api/v1/admin/settings', { token });
  check('dispatcher cannot read admin settings -> 403', noRole.status === 403);

  // speed things up for the test
  await http('PATCH', '/api/v1/admin/settings', { token: adminToken, body: { speedMultiplier: 20, autoReject: false, autoAssign: false } });

  // ---- realtime listeners
  const events = [];
  const dispatcherSocket = io(BASE, { auth: { token } });
  await new Promise((res, rej) => {
    dispatcherSocket.on('connect', res);
    dispatcherSocket.on('connect_error', rej);
  });
  dispatcherSocket.on('incident:new', (p) => events.push(['incident:new', p._id]));
  dispatcherSocket.on('incident:status', (p) => events.push(['status', p.status]));
  let positions = 0;
  dispatcherSocket.on('ambulance:position', () => positions++);

  // ---- 1. create + idempotency
  const key = 'idem-' + Date.now();
  const body = accident();
  const created = await http('POST', '/api/v1/incidents', { key: API_KEY, body, headers: { 'Idempotency-Key': key } });
  check('incident created (201) with RECEIVED status', created.status === 201 && created.json.status === 'RECEIVED', JSON.stringify(created.json));
  check('response includes trackingToken', !!created.json.trackingToken);
  check('Severe wound -> priority P1', created.json.priority === 'P1');
  const id = created.json.id;

  const again = await http('POST', '/api/v1/incidents', { key: API_KEY, body, headers: { 'Idempotency-Key': key } });
  check('same Idempotency-Key returns same incident (no duplicate)', again.status === 200 && again.json.id === id);

  // reporter socket using only the tracking token
  const reporterSocket = io(BASE, { auth: { incidentId: id, trackingToken: created.json.trackingToken } });
  const reporterEvents = [];
  await new Promise((res) => reporterSocket.on('subscribed', res));
  reporterSocket.on('incident:status', (p) => reporterEvents.push(p.status));
  reporterSocket.on('ambulance:position', () => reporterEvents.push('pos'));

  const badTok = io(BASE, { auth: { incidentId: id, trackingToken: 'nope' } });
  const badTokResult = await new Promise((res) => {
    badTok.on('error', () => res('rejected'));
    badTok.on('disconnect', () => res('rejected'));
    setTimeout(() => res('still-connected'), 1500);
  });
  check('wrong trackingToken is rejected', badTokResult === 'rejected');
  badTok.close();

  // ---- 2. invalid transition
  const early = await http('POST', '/api/v1/dispatches', { token, body: { incidentId: id } });
  check('cannot assign before accepting -> 409', early.status === 409, JSON.stringify(early.json));

  // ---- 3. candidates, accept, assign
  const cands = await http('GET', `/api/v1/incidents/${id}/candidates`, { token });
  check('candidates list ambulances + hospitals', cands.json.ambulances.length > 0 && cands.json.hospitals.length > 0);
  check('severe case ranks a trauma hospital first', cands.json.hospitals[0].hasTrauma === true);

  const acc = await http('POST', `/api/v1/incidents/${id}/accept`, { token });
  check('accept -> ACCEPTED', acc.json.status === 'ACCEPTED');

  const asg = await http('POST', '/api/v1/dispatches', { token, body: { incidentId: id } });
  check('assign nearest -> AMBULANCE_ASSIGNED', asg.status === 201 && asg.json.incident.status === 'AMBULANCE_ASSIGNED', JSON.stringify(asg.json).slice(0, 200));
  const predicted = asg.json.incident.dispatch.predictedEtaSeconds;
  check('route + predicted ETA present', asg.json.incident.dispatch.route.length >= 2 && predicted > 0);
  console.log(`  info  route source: ${asg.json.incident.dispatch.routeSource}, predicted ETA ${predicted}s (at 20x speed)`);

  // ---- 4. full lifecycle
  await waitForStatus(id, token, 'EN_ROUTE_TO_SCENE');
  check('reached EN_ROUTE_TO_SCENE', true);
  await waitForStatus(id, token, 'ARRIVED_AT_SCENE');
  check('reached ARRIVED_AT_SCENE', true);
  await waitForStatus(id, token, 'TRANSPORTING');
  check('reached TRANSPORTING', true);
  await waitForStatus(id, token, 'ARRIVED_AT_HOSPITAL');
  check('reached ARRIVED_AT_HOSPITAL', true);
  const done = await waitForStatus(id, token, 'COMPLETED');
  check('reached COMPLETED', true);
  check('event log has the full lifecycle in order', ['CREATED', 'RECEIVED', 'ACCEPTED', 'AMBULANCE_ASSIGNED', 'EN_ROUTE_TO_SCENE', 'ARRIVED_AT_SCENE', 'TRANSPORTING', 'ARRIVED_AT_HOSPITAL', 'COMPLETED'].every((s, i) => done.events.filter((e) => e.status === s).length >= 1 && (i === 0 || done.events.findIndex((e) => e.status === s) > done.events.findIndex((e) => e.status === ['CREATED', 'RECEIVED', 'ACCEPTED', 'AMBULANCE_ASSIGNED', 'EN_ROUTE_TO_SCENE', 'ARRIVED_AT_SCENE', 'TRANSPORTING', 'ARRIVED_AT_HOSPITAL', 'COMPLETED'][i - 1]))));
  check('live positions streamed over WebSocket', positions > 3, `positions=${positions}`);
  check('reporter (token only) received status + position events', reporterEvents.includes('COMPLETED') && reporterEvents.includes('pos'));
  check('dispatcher received incident:new', events.some((e) => e[0] === 'incident:new'));

  // ---- 5. cancel before dispatch
  const c2 = await http('POST', '/api/v1/incidents', { key: API_KEY, body: accident({ ai: { severity: 'Mild' } }) });
  check('Mild -> priority P3', c2.json.priority === 'P3');
  const canc = await http('POST', `/api/v1/incidents/${c2.json.id}/cancel`, { key: API_KEY });
  check('reporter cancel with API key -> CANCELLED', canc.json.status === 'CANCELLED');
  const acc2 = await http('POST', `/api/v1/incidents/${c2.json.id}/accept`, { token });
  check('cannot accept a cancelled incident -> 409', acc2.status === 409);

  // ---- 6. breakdown + automatic reassignment
  const c3 = await http('POST', '/api/v1/incidents', { key: API_KEY, body: accident() });
  await http('POST', `/api/v1/incidents/${c3.json.id}/accept`, { token });
  const a3 = await http('POST', '/api/v1/dispatches', { token, body: { incidentId: c3.json.id } });
  const firstCall = a3.json.incident.dispatch.ambulance.callSign;
  await waitForStatus(c3.json.id, token, 'EN_ROUTE_TO_SCENE');
  const sc = await http('POST', `/api/v1/dispatches/${a3.json.id}/scenario`, { token, body: { action: 'breakdown', atPct: 0.1 } });
  check('breakdown scenario accepted', sc.status === 200);
  await waitForStatus(c3.json.id, token, 'ARRIVED_AT_SCENE');
  const after = (await http('GET', `/api/v1/incidents/${c3.json.id}`, { token })).json;
  check('a different ambulance took over after breakdown', after.dispatch.ambulance.callSign !== firstCall, `${firstCall} -> ${after.dispatch.ambulance.callSign}`);
  check('event log shows REASSIGNED', after.events.some((e) => e.status === 'REASSIGNED'));

  // ---- 7. auto-reject scenario
  await http('PATCH', '/api/v1/admin/settings', { token: adminToken, body: { autoReject: true } });
  const c4 = await http('POST', '/api/v1/incidents', { key: API_KEY, body: accident() });
  const r4 = (await http('GET', `/api/v1/incidents/${c4.json.id}`, { token })).json;
  check('autoReject scenario -> REJECTED', r4.status === 'REJECTED');
  await http('PATCH', '/api/v1/admin/settings', { token: adminToken, body: { autoReject: false } });

  // ---- 8. validation
  const v = await http('POST', '/api/v1/incidents', { key: API_KEY, body: { victimCount: 1 } });
  check('missing location -> 400', v.status === 400);

  // ---- 9. metrics
  const m = await http('GET', '/api/v1/metrics', { token });
  check('metrics endpoint returns incident counts', m.status === 200 && m.json.incidents.total >= 4);
  console.log('  info  metrics:', JSON.stringify(m.json.timingSeconds), 'ETA err:', JSON.stringify(m.json.etaAbsoluteErrorSeconds));

  dispatcherSocket.close();
  reporterSocket.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('TEST CRASHED:', e);
  process.exit(1);
});
