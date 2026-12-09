# ResQ-Sim — simulated emergency-services platform for MedResQ

ResQ-Sim pretends to be a rescue service (like Rescue 1122). MedResQ sends it an incident through a normal REST API, a dispatcher accepts it, and a simulated ambulance drives along real roads to the scene and then to a hospital. Everything is streamed live over WebSocket.

> **ResQ-Sim is a simulation. It is not connected to any real emergency service. For a real emergency call 1122.**
> Every API response carries an `X-Simulation: true` header, and every incident is marked `simulated: true`. Show a visible banner in both front-ends.

This repo is the **backend** (API + ambulance simulator). The React dashboard and the MedResQ tracking screen are the next step; they only need the endpoints and socket events listed below.

---

## Run it

Requirements: Node 20+ and MongoDB (local install or a free Atlas cluster).

```bash
npm install
cp .env.example .env        # edit MONGO_URI, keys, secrets
npm start                   # http://localhost:5001
```

No MongoDB yet? Set `MONGO_URI=memory` in `.env` for a throwaway in-memory database (data is lost on restart).

First start seeds: 4 simulation stations, 8 ambulances, 4 hospitals around Sargodha, and two users:

| user | password | role |
|---|---|---|
| dispatcher | dispatch123 | dispatcher |
| admin | admin123 | admin |

**Change these before putting the server on the internet.**

### Real hospitals and stations from OpenStreetMap

By default the seed uses a small built-in fallback set (approximate coordinates, fictional "SIM" stations). To use **real positions from OpenStreetMap**:

```bash
npm run fetch-osm        # downloads hospitals + ambulance/rescue stations around Sargodha (20 km)
npm run seed             # wipes stations/ambulances/hospitals and loads the downloaded data
npm start
```

- The data is saved to `src/data/osm-places.json`. Commit that file so your team and the examiners get the same places.
- Other city or radius: `npm run fetch-osm -- --lat 31.5204 --lng 74.3587 --radius 15000`.
- Needs internet access to the Overpass API (the script tries 3 public servers). If one is busy, wait a minute and retry.
- Unnamed places are skipped. Each station gets 2 ambulances.
- If OSM has no mapped ambulance stations in your area, the built-in stations are used (hospitals still come from OSM). You can then add stations by hand in `src/seed.js` or map them on openstreetmap.org.
- OSM does **not** contain live bed counts. `availableBeds` is a simulated value (about 10% of `beds`, or of 50 when `beds` is not tagged).
- `hasTrauma` is a guess: the `emergency=yes` tag, or a name like DHQ / teaching / trauma. Check the list the script prints and edit the JSON if a hospital is wrong.
- Credit "© OpenStreetMap contributors (ODbL)" in your report and in the dashboard footer.

### Test it

With the server running (for a fast test start it with `SIM_SPEED_MULTIPLIER=20 SCENE_DWELL_SEC=2 HOSPITAL_DWELL_SEC=2`):

```bash
npm run test:smoke
```

It plays a complete incident (report → accept → assign → scene → hospital → completed) and also checks idempotency, invalid transitions, cancel, ambulance breakdown with automatic reassignment, the auto-reject scenario and auth. It passed 33/33 here.

---

## How the pieces fit

```
MedResQ backend ──POST /incidents (X-API-Key)──▶  ResQ-Sim API  ◀── dispatcher dashboard (JWT)
        ▲                                             │  │
        │◀── signed webhook on every status change ───┘  │
        │◀── Socket.IO: positions, ETA, status ──────────┘
   reporter's phone
```

Status lifecycle (every change is stored in the `StatusEvent` log, never overwritten):

```
CREATED → RECEIVED → ACCEPTED → AMBULANCE_ASSIGNED → EN_ROUTE_TO_SCENE → ARRIVED_AT_SCENE
        → TRANSPORTING → ARRIVED_AT_HOSPITAL → COMPLETED
side states: REJECTED, REASSIGNED, CANCELLED, TIMED_OUT, FALSE_ALARM
```

Illegal jumps return `409 invalid_transition`.

## API (all under `/api/v1`)

Full spec: [`openapi.yaml`](./openapi.yaml).

| Method & path | Auth | Purpose |
|---|---|---|
| `POST /auth/login` | none | dispatcher login → JWT |
| `POST /incidents` | API key | MedResQ submits an incident. Send an `Idempotency-Key` header. Returns `id` and `trackingToken` |
| `GET /incidents/:id` | API key or JWT | full status, AI report, dispatch, route, event log |
| `POST /incidents/:id/cancel` | API key or JWT | reporter cancels (false alarm protection) |
| `GET /incidents` | JWT | dispatcher list (`?active=true`) |
| `GET /incidents/:id/candidates` | JWT | nearest free ambulances and suggested hospitals |
| `POST /incidents/:id/accept` · `/reject` · `/false-alarm` | JWT | dispatcher actions |
| `POST /dispatches` | JWT | assign ambulance. Body `{incidentId, ambulanceId?, hospitalId?}`; omitted = nearest |
| `POST /dispatches/:id/scenario` | JWT | demo panel: `{action:"traffic",factor:0.4}` · `{action:"breakdown",atPct:0.3}` · `{action:"clear"}` |
| `GET /ambulances` · `/hospitals` · `/stations` | JWT | directories |
| `GET/PATCH /admin/settings` | admin | `autoAssign`, `autoReject`, `speedMultiplier`, `ackTimeoutSec`, `webhookFailureRate`, … |
| `GET /admin/webhook-logs` | admin | delivery attempts, dead letters |
| `GET /metrics` | JWT | numbers for your evaluation chapter |
| `POST /admin/reset` | admin | wipe incidents and reseed |

### Example: MedResQ submits an incident

```bash
curl -X POST http://localhost:5001/api/v1/incidents \
  -H "X-API-Key: medresq-dev-key" -H "Idempotency-Key: report-123" \
  -H "Content-Type: application/json" -d '{
    "externalId": "MRQ-123",
    "reporter": {"name": "Ali", "phone": "0300-1234567"},
    "location": {"lat": 32.0775, "lng": 72.6805, "address": "Near Satellite Town"},
    "victimCount": 1,
    "consciousness": "conscious",
    "ai": {
      "woundType": "laceration", "severity": "Severe", "confidence": 0.87,
      "transcript": "...", "entities": {"injuryType": "bleeding", "panicIndicators": ["urgent tone"]}
    },
    "media": {"imageUrl": "https://...", "audioUrl": "https://..."}
  }'
```

`priority` is optional. If you leave it out, ResQ-Sim computes it: Severe or unconscious → P1, Moderate → P2, Mild → P3, and 3+ victims bumps it up one level.

## Live updates (Socket.IO)

Connect with one of:

```js
io(URL, { auth: { token } })                              // dispatcher JWT: gets everything
io(URL, { auth: { apiKey } })                             // MedResQ backend: emit("subscribe", {incidentId})
io(URL, { auth: { incidentId, trackingToken } })          // reporter's phone: only its own incident
```

| Event | Payload highlights |
|---|---|
| `incident:new` (dispatchers) | full incident detail |
| `incident:status` | `{incidentId, status, note, actor, at}` |
| `dispatch:assigned` | `{callSign, etaSeconds, route:[[lat,lng],…], hospital}` — draw the route once |
| `ambulance:position` | `{lat, lng, heading, etaSeconds, phase, progressPct}` — every tick (1 s) |
| `incident:escalated` (dispatchers) | no acknowledgment in time; sent to next-nearest station |
| `hospital:prearrival` (dispatchers) | hospital gets the AI report before the patient arrives |
| `dispatch:ended` | completed, cancelled or broke down |

## Webhooks (ResQ-Sim → MedResQ)

Set `MEDRESQ_WEBHOOK_URL`. On every status change ResQ-Sim POSTs JSON with:

- `X-ResQ-Timestamp` – unix seconds
- `X-ResQ-Signature` – `sha256=` + HMAC-SHA256 of `"<timestamp>.<raw body>"` using `WEBHOOK_SECRET`

Per-incident order is preserved. Failed deliveries retry with exponential backoff (up to 5 attempts by default), then are **dead-lettered** (kept in `webhooklogs` / `GET /admin/webhook-logs`).

Verify in MedResQ's Express backend (use the **raw** body):

```js
const crypto = require('crypto');
app.post('/medresq/webhooks/status', express.raw({ type: 'application/json' }), (req, res) => {
  const ts = req.get('X-ResQ-Timestamp');
  const expected = 'sha256=' + crypto.createHmac('sha256', process.env.WEBHOOK_SECRET)
    .update(`${ts}.${req.body.toString()}`).digest('hex');
  const given = req.get('X-ResQ-Signature') || '';
  const ok = given.length === expected.length &&
             crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  if (!ok || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return res.sendStatus(401);
  const event = JSON.parse(req.body.toString());   // {incidentId, status, ...}
  // update your DB / push to the reporter here
  res.sendStatus(200);
});
```

> Tip: Node's `fetch` refuses some "browser-unsafe" ports (for example 6000 and 6665–6669). Run your MedResQ backend on a normal port such as 5000.

## The adapter idea (for your report)

In the MedResQ backend, never call ResQ-Sim directly from business code. Define one interface:

```js
// DispatchProvider: createRequest(report) → {id, trackingToken}, getStatus(id), cancel(id)
class SimulatedProvider { /* calls ResQ-Sim with fetch + X-API-Key */ }
class Rescue1122Provider { /* future: same methods, real service */ }
```

Swapping the real service in later is then a config change, and you can describe this design choice in your methodology.

## Simulation details

- **Roads:** routes come from the public OSRM server (OpenStreetMap). If OSRM is unreachable, a straight line is used so the demo never breaks (`routeSource` tells you which).
- **Speed:** `AMBULANCE_SPEED_KMH` × random ±`SIM_SPEED_JITTER` (smoothed), so ETAs are not perfect. Predicted ETA is saved at assignment time, so `GET /metrics` can report real ETA error.
- **Demo speed-up:** `SIM_SPEED_MULTIPLIER=5` makes everything 5× faster. Change it live via `PATCH /admin/settings`.
- **Escalation:** if nobody accepts within `ACK_TIMEOUT_SEC`, the incident goes to the next-nearest station; when none are left it becomes `TIMED_OUT`.
- **Breakdown:** only allowed while heading to the scene. The next nearest free ambulance is assigned automatically.
- **Hospital choice:** nearest with free beds; Severe cases prefer a trauma-capable hospital.
- **No auth on real-world data:** only use test photos/audio you have permission for.

## Known limits (honest list)

- Ambulances stay at the hospital after a call (they do not drive back to the station).
- One hospital bed is consumed per incident at arrival; beds are not restored.
- Simulator state is single-process. Run one server instance (fine for a demo / FYP).
- Media is stored by URL only. MedResQ keeps the files; ResQ-Sim just links to them.
- The settings (`/admin/settings`) are in memory and reset on restart.
- OSRM public server is for light/demo use. Self-host OSRM for load tests.

## Layout

```
src/
  server.js, app.js, config.js, db.js, seed.js
  models/index.js          Mongoose schemas + status transition table
  routes/api.js            REST endpoints
  services/incidentService.js   create/accept/assign/cancel, priority, candidates
  services/realtime.js     Socket.IO rooms + auth
  services/webhook.js      signed webhooks, retry, dead-letter
  simulator/engine.js      1-second tick: movement, ETA, arrival, escalation, scenarios
  lib/                     geo math, OSRM routing, JWT/HMAC, runtime settings
scripts/smoke-test.js      end-to-end test
scripts/fetch-osm.js       download real hospitals/stations from OpenStreetMap
src/data/osm-places.json   (created by fetch-osm)
```
