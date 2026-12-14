const mongoose = require('mongoose');
const { Schema } = mongoose;

// ---------- Status lifecycle ----------
const STATUSES = [
  'CREATED',
  'RECEIVED',
  'ACCEPTED',
  'AMBULANCE_ASSIGNED',
  'EN_ROUTE_TO_SCENE',
  'ARRIVED_AT_SCENE',
  'TRANSPORTING',
  'ARRIVED_AT_HOSPITAL',
  'COMPLETED',
  // side states
  'REJECTED',
  'REASSIGNED',
  'CANCELLED',
  'TIMED_OUT',
  'FALSE_ALARM',
];

// Allowed transitions. Anything else is refused (409).
const TRANSITIONS = {
  CREATED: ['RECEIVED', 'CANCELLED'],
  RECEIVED: ['ACCEPTED', 'REJECTED', 'TIMED_OUT', 'CANCELLED', 'FALSE_ALARM'],
  ACCEPTED: ['AMBULANCE_ASSIGNED', 'REJECTED', 'CANCELLED', 'FALSE_ALARM'],
  AMBULANCE_ASSIGNED: ['EN_ROUTE_TO_SCENE', 'REASSIGNED', 'CANCELLED'],
  EN_ROUTE_TO_SCENE: ['ARRIVED_AT_SCENE', 'REASSIGNED', 'CANCELLED'],
  ARRIVED_AT_SCENE: ['TRANSPORTING', 'FALSE_ALARM'],
  TRANSPORTING: ['ARRIVED_AT_HOSPITAL'],
  ARRIVED_AT_HOSPITAL: ['COMPLETED'],
  REASSIGNED: ['AMBULANCE_ASSIGNED', 'CANCELLED'],
  // terminal
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
  TIMED_OUT: [],
  FALSE_ALARM: [],
};
const TERMINAL = Object.keys(TRANSITIONS).filter((s) => TRANSITIONS[s].length === 0);

const geoPoint = {
  lat: { type: Number, required: true, min: -90, max: 90 },
  lng: { type: Number, required: true, min: -180, max: 180 },
};

// ---------- Incident ----------
const incidentSchema = new Schema(
  {
    externalId: { type: String, index: true }, // MedResQ's own report id
    idempotencyKey: { type: String, unique: true, sparse: true },
    trackingToken: { type: String, select: false }, // lets the reporter's phone subscribe to live updates
    reporter: {
      name: String,
      phone: String,
    },
    location: { ...geoPoint, address: String, accuracyM: Number },
    victimCount: { type: Number, default: 1, min: 1 },
    consciousness: { type: String, enum: ['conscious', 'unconscious', 'unknown'], default: 'unknown' },
    ai: {
      woundType: String,
      severity: { type: String, enum: ['Mild', 'Moderate', 'Severe', null], default: null },
      confidence: Number,
      transcript: String, // Urdu transcript from Whisper
      transcriptEn: String, // English translation from Whisper
      detectedLanguage: String, // e.g. "ur"
      bleeding: String, // "Bleeding" | "No_Bleeding" from image model 3
      symptoms: String, // what the reporter typed (or the English voice text)
      entities: {
        injuryType: String,
        reportedSeverity: String,
        panicIndicators: [String],
      },
    },
    media: { imageUrl: String, audioUrl: String },
    priority: { type: String, enum: ['P1', 'P2', 'P3'], default: 'P2' },
    status: { type: String, enum: STATUSES, default: 'CREATED', index: true },
    isSimulation: { type: Boolean, default: true },
    assignedStationId: { type: Schema.Types.ObjectId, ref: 'Station' },
    ackDeadline: Date,
    escalations: { type: Number, default: 0 },
    triedStationIds: [{ type: Schema.Types.ObjectId, ref: 'Station' }],
  },
  { timestamps: true }
);

// ---------- Station (ambulance base) ----------
const stationSchema = new Schema({
  name: { type: String, required: true },
  ...geoPoint,
  city: String,
});

// ---------- Ambulance ----------
const ambulanceSchema = new Schema({
  callSign: { type: String, required: true, unique: true },
  stationId: { type: Schema.Types.ObjectId, ref: 'Station', required: true },
  status: { type: String, enum: ['AVAILABLE', 'BUSY', 'OFFLINE', 'BROKEN_DOWN'], default: 'AVAILABLE' },
  lat: { type: Number, required: true },
  lng: { type: Number, required: true },
  heading: { type: Number, default: 0 },
  crew: [String],
  currentDispatchId: { type: Schema.Types.ObjectId, ref: 'Dispatch', default: null },
});

// ---------- Hospital ----------
const hospitalSchema = new Schema({
  name: { type: String, required: true },
  ...geoPoint,
  city: String,
  specialties: [String],
  totalBeds: { type: Number, default: 50 },
  availableBeds: { type: Number, default: 10 },
  hasTrauma: { type: Boolean, default: false },
});

// ---------- Dispatch (one ambulance sent to one incident) ----------
const dispatchSchema = new Schema(
  {
    incidentId: { type: Schema.Types.ObjectId, ref: 'Incident', required: true, index: true },
    ambulanceId: { type: Schema.Types.ObjectId, ref: 'Ambulance', required: true },
    hospitalId: { type: Schema.Types.ObjectId, ref: 'Hospital' },
    phase: {
      type: String,
      enum: ['TO_SCENE', 'AT_SCENE', 'TO_HOSPITAL', 'AT_HOSPITAL', 'DONE', 'ABORTED'],
      default: 'TO_SCENE',
    },
    route: {
      coords: [Number], // flat [lat,lng,lat,lng,...] polyline of the current leg
      distanceM: Number,
      durationS: Number,
      source: { type: String, enum: ['osrm', 'straight-line'] },
    },
    progressM: { type: Number, default: 0 }, // metres travelled along current leg
    etaSeconds: Number,
    predictedEtaSeconds: Number, // ETA given at assignment time, for ETA-error evaluation
    dwellRemainingS: { type: Number, default: 0 },
    active: { type: Boolean, default: true, index: true },
    scenario: {
      delayFactor: { type: Number, default: 1 }, // 0.5 = half speed (traffic)
      breakdownAtPct: { type: Number, default: null }, // e.g. 0.4 = breaks down at 40% of leg
    },
    assignedBy: String,
    emailNotification: {
      status: { type: String, enum: ['skipped', 'sent', 'failed'], default: 'skipped' },
      recipient: String,
      sentAt: Date,
      error: String,
    },
  },
  { timestamps: true }
);

// ---------- StatusEvent (event log: every transition, never overwritten) ----------
const statusEventSchema = new Schema({
  incidentId: { type: Schema.Types.ObjectId, ref: 'Incident', required: true, index: true },
  dispatchId: { type: Schema.Types.ObjectId, ref: 'Dispatch' },
  status: { type: String, required: true },
  note: String,
  actor: { type: String, default: 'system' }, // system | dispatcher:<name> | medresq | simulator
  at: { type: Date, default: Date.now },
});

// ---------- Dispatcher user ----------
const userSchema = new Schema({
  username: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['dispatcher', 'admin'], default: 'dispatcher' },
  displayName: String,
});

// ---------- Webhook delivery log (for "alert delivery success rate") ----------
const webhookLogSchema = new Schema({
  incidentId: { type: Schema.Types.ObjectId, ref: 'Incident', index: true },
  status: String,
  attempts: { type: Number, default: 0 },
  delivered: { type: Boolean, default: false },
  lastError: String,
  deadLettered: { type: Boolean, default: false },
  payload: Schema.Types.Mixed,
  createdAt: { type: Date, default: Date.now },
  deliveredAt: Date,
});

module.exports = {
  STATUSES,
  TRANSITIONS,
  TERMINAL,
  Incident: mongoose.model('Incident', incidentSchema),
  Station: mongoose.model('Station', stationSchema),
  Ambulance: mongoose.model('Ambulance', ambulanceSchema),
  Hospital: mongoose.model('Hospital', hospitalSchema),
  Dispatch: mongoose.model('Dispatch', dispatchSchema),
  StatusEvent: mongoose.model('StatusEvent', statusEventSchema),
  User: mongoose.model('User', userSchema),
  WebhookLog: mongoose.model('WebhookLog', webhookLogSchema),
};
