'use strict';
const $ = (id) => document.getElementById(id);
const state = {
  cameras: [], lastAlert: null, clips: 0, dispatcherSent: null, dispatcherFailed: null,
  dispatcherSending: null, view: 'live', socket: null, audio: null
};

// Build DOM with text nodes only, so camera names and notes can never inject HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

async function api(path, options = {}) {
  if (options.json) {
    options.body = JSON.stringify(options.json);
    options.headers = { 'Content-Type': 'application/json' };
  }
  const res = await fetch('/api' + path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Request failed');
  return data;
}

async function start() {
  await refreshCameras();
  $('app').hidden = false;
  connect();
}

function connect() {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const socket = new WebSocket(`${scheme}://${location.host}/ws`);
  state.socket = socket;
  socket.onmessage = (e) => update(JSON.parse(e.data));
  socket.onclose = (e) => {
    if (state.socket !== socket) return;
    $('conn').textContent = 'disconnected, retrying…';
    setTimeout(() => state.socket === socket && connect(), 2000);
  };
}

function update({ cameras, alerts, inference_ms, threshold, dispatcher }) {
  state.feeds = cameras;
  $('conn').textContent = `live · ${inference_ms} ms / window`;
  const link = $('dispatcher');
  if (link) {
    if (dispatcher?.configured) {
      link.textContent = 'Dispatcher linked';
      link.className = 'pill ok';
      link.title = 'Accident alerts are sent to ResQ-Sim.';
    } else {
      link.textContent = 'Dispatcher not linked';
      link.className = 'pill bad';
      link.title = 'Set CCTV_DISPATCHER_URL and CCTV_DISPATCHER_API_KEY in cctv/.env, then restart CCTV.';
    }
  }
  $('badge').textContent = alerts.unreviewed;
  $('badge').hidden = !alerts.unreviewed;
  const isNew = state.lastAlert !== null && alerts.id > state.lastAlert;
  const clipReady = alerts.clips !== state.clips;
  const deliveryChanged = alerts.dispatcher_sent !== state.dispatcherSent
    || alerts.dispatcher_failed !== state.dispatcherFailed
    || alerts.dispatcher_sending !== state.dispatcherSending;
  state.lastAlert = alerts.id;
  state.clips = alerts.clips;
  state.dispatcherSent = alerts.dispatcher_sent;
  state.dispatcherFailed = alerts.dispatcher_failed;
  state.dispatcherSending = alerts.dispatcher_sending;
  if (isNew) notify();
  // don't rebuild the list while someone is watching a clip or typing a note
  const busy = [...document.querySelectorAll('#alertList video')].some((v) => !v.paused)
    || document.activeElement?.closest('#alertList');
  if ((isNew || clipReady || deliveryChanged) && state.view === 'alerts' && !busy) refreshAlerts();

  for (const cam of cameras) {
    const tile = document.querySelector(`.tile[data-id="${cam.id}"]`);
    if (!tile) continue;
    tile.classList.toggle('alarm', cam.active);
    const status = tile.querySelector('.status');
    status.className = `status ${cam.status}`;
    status.textContent = cam.status;
    status.title = cam.error;
    const last = cam.scores.at(-1);
    tile.querySelector('.score').textContent = last === undefined ? 'warming up' : `score ${last.toFixed(2)}`;
    const clock = tile.querySelector('.clock');
    if (clock) clock.textContent = scanLabel(cam);
    const bar = tile.querySelector('.scan i');
    if (bar) bar.style.width = `${scanPercent(cam)}%`;
    const delivery = tile.querySelector('.delivery');
    if (delivery) {
      delivery.textContent = cam.last_alert ? shortDelivery(cam.last_alert) : cam.status === 'ended' ? 'Finished: no accident found' : 'No accident yet';
      delivery.className = `delivery ${cam.last_alert?.status || 'idle'}`;
    }
    const verdict = tile.querySelector('.verdict');
    const hit = cam.last_alert;
    const text = hit ? `Accident detected|${Math.round(hit.peak * 100)}% confidence, ${hit.at_s} s into the video`
      : cam.status === 'ended' ? 'No accident detected|The whole video was checked'
      : 'Checking for accidents|Please wait';
    const [title, detail] = text.split('|');
    verdict.className = `verdict ${hit ? 'hit' : cam.status === 'ended' ? 'clear' : ''}`;
    if (verdict.dataset.text !== text) {
      verdict.dataset.text = text;
      verdict.replaceChildren(el('b', { textContent: title }), el('span', { textContent: detail }),
        ...(hit ? [el('button', { textContent: 'Review alert', onclick: () => show('alerts') })] : []));
    }
    drawScores(tile.querySelector('svg'), cam.scores, threshold);
  }
  paintVideoProgress();
}

function scanPercent(cam) {
  if (!cam.duration_s) return cam.status === 'ended' ? 100 : 0;
  return Math.max(0, Math.min(100, Math.round((Number(cam.time_s) / cam.duration_s) * 100)));
}

function scanLabel(cam) {
  if (cam.kind !== 'upload') return 'production feed';
  if (cam.status === 'ended') return 'analysis complete';
  const at = Number(cam.time_s || 0).toFixed(0);
  return cam.duration_s ? `scanning ${at}s / ${Number(cam.duration_s).toFixed(0)}s` : `scanning ${at}s`;
}

function priorityOf(peak) {
  if (peak >= 0.9) return 'P1';
  if (peak >= 0.75) return 'P2';
  return 'P3';
}

function shortDelivery(alert) {
  if (alert.status === 'sent') return `Sent to ResQ-Sim · ${alert.incident_id || 'incident created'}`;
  if (alert.status === 'sending') return 'Sending to ResQ-Sim…';
  if (alert.status === 'failed') return 'Dispatcher delivery failed';
  if (alert.status === 'missing_location') return 'Add a map location to send this';
  if (alert.status === 'disabled' || alert.status === 'configuration_error') return 'Dispatcher is not linked';
  return 'Accident recorded locally';
}

function paintVideoProgress() {
  document.querySelectorAll('[data-progress]').forEach((node) => {
    const cam = (state.feeds || []).find((c) => c.file === node.dataset.progress);
    if (!cam) {
      node.textContent = 'Not analyzing';
      return;
    }
    const alert = cam.last_alert ? ` · ${shortDelivery(cam.last_alert)}` : '';
    node.textContent = `${scanLabel(cam)} · ${scanPercent(cam)}%${alert}`;
  });
}

function drawScores(svg, scores, threshold) {
  const NS = 'http://www.w3.org/2000/svg';
  const make = (tag, attrs) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const y = (p) => 42 - p * 40;
  const points = scores.map((p, i) => `${(i + 60 - scores.length) * 5},${y(p)}`).join(' ');
  svg.replaceChildren(
    make('line', { x1: 0, x2: 300, y1: y(threshold), y2: y(threshold), stroke: '#ff5c5c', 'stroke-dasharray': '4 4' }),
    make('polyline', { points, fill: 'none', stroke: '#4c8dff', 'stroke-width': 1.5 }),
  );
}

function notify() {
  const banner = $('banner');
  banner.textContent = 'Accident detected. Select to review the alert.';
  banner.hidden = false;
  if (state.audio) {
    const osc = state.audio.createOscillator();
    osc.frequency.value = 880;
    osc.connect(state.audio.destination);
    osc.start();
    osc.stop(state.audio.currentTime + 0.6);
  }
  if (window.Notification?.permission === 'granted') new Notification('Possible accident detected');
}

// ---------- live wall ----------
function pollFrame(img, id) {
  if (!img.isConnected) return;
  if (img.closest('[data-panel]')?.hidden || document.hidden || $('app').hidden) return setTimeout(() => pollFrame(img, id), 400);
  const next = new Image();
  next.onload = () => { img.src = next.src; setTimeout(() => pollFrame(img, id), 120); };
  next.onerror = () => setTimeout(() => pollFrame(img, id), 2000);
  next.src = `/api/cameras/${id}/frame.jpg?t=${Date.now()}`;
}

function makeTile(cam) {
  const img = el('img', { alt: `Live view of ${cam.name}` });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 300 44');
  svg.setAttribute('preserveAspectRatio', 'none');
  const upload = String(cam.source).startsWith('file:');
  const tile = el('article', { className: 'tile' },
    el('div', { className: 'verdict', role: 'status' }), img,
    el('div', { className: 'scan', hidden: !upload }, el('i')),
    el('div', { className: 'meta' },
      el('div', {},
        el('strong', { textContent: cam.name }),
        el('div', { className: 'muted clock', textContent: upload ? 'queued for analysis' : 'production feed' }),
        el('div', { className: 'delivery idle', textContent: 'No accident yet' })),
      el('span', { className: `kind ${upload ? 'upload' : ''}`, textContent: upload ? 'Upload' : 'Live' }),
      el('span', { className: 'score muted' }),
      el('span', { className: 'status', textContent: 'connecting' })),
    svg);
  tile.dataset.id = cam.id;
  queueMicrotask(() => pollFrame(img, cam.id));
  return tile;
}

function emptySector(title, copy, label, view) {
  return el('div', { className: 'empty-sector' },
    el('strong', { textContent: title }),
    el('p', { className: 'muted', textContent: copy }),
    el('button', { className: 'primary', textContent: label, onclick: () => show(view) }));
}

function renderWall() {
  const active = state.cameras.filter((c) => c.enabled);
  const uploads = active.filter((c) => String(c.source).startsWith('file:'));
  const live = active.filter((c) => !String(c.source).startsWith('file:'));
  const stats = $('liveStats');
  if (stats) {
    stats.replaceChildren(
      stat('Production', live.length),
      stat('Sent to ResQ-Sim', state.dispatcherSent ?? 0),
    );
  }
  $('wallLive').replaceChildren(...(live.length ? live.map(makeTile) : [
    emptySector('No production cameras', 'Add an RTSP stream or a webcam. These feeds stay separate from uploaded videos.', 'Add a camera', 'cameras'),
  ]));
  $('wallUpload').replaceChildren(...(uploads.length ? uploads.map(makeTile) : [
    el('p', { className: 'empty-sector muted', textContent: 'The video and its score appear here.' }),
  ]));
}

// ---------- alerts ----------
async function refreshAlerts() {
  const status = $('filter').value;
  const alerts = await api('/alerts' + (status ? `?status=${status}` : ''));
  fillHistory();
  if (!alerts.length) {
    $('alertList').replaceChildren(el('p', { className: 'muted', textContent: 'No alerts.' }));
    return;
  }
  $('alertList').replaceChildren(...alerts.slice(0, 4).map((a) => {
    const snapshot = `/api/evidence/${a.snapshot}`;
    const media = a.clip
      ? el('video', { src: `/api/evidence/${a.clip}`, controls: true, preload: 'none', poster: snapshot })
      : el('img', { src: snapshot, alt: 'Snapshot at detection' });
    const note = el('input', { value: a.note, placeholder: 'Note', maxLength: 500, ariaLabel: 'Note' });
    const review = (next) => async () => {
      await api(`/alerts/${a.id}`, { method: 'PATCH', json: { status: next, note: note.value } });
      refreshAlerts();
    };
    const meter = el('div', { className: 'meter', title: 'Model confidence' }, el('i'));
    meter.firstChild.style.width = `${Math.round(a.peak * 100)}%`;
    const where = a.lat != null ? a : state.cameras.find((c) => c.id === a.camera_id);
    return el('article', { className: `alert ${a.status}` }, media,
      el('div', { className: 'body' },
        el('div', { className: 'chips' },
          el('span', { className: `chip ${priorityOf(a.peak).toLowerCase()}`, textContent: priorityOf(a.peak) }),
          el('span', { className: 'chip', textContent: { upload: 'Uploaded video', live: 'Live camera' }[a.kind] || 'Earlier alert' }),
          el('span', { className: 'chip', textContent: `${(a.peak * 100).toFixed(0)}% confidence` })),
        el('strong', { textContent: a.camera_name.replace(/^\d+_/, '') }),
        el('span', { className: 'muted', textContent:
          `${new Date(a.created_at * 1000).toLocaleString()} · ${a.status.replace('_', ' ')}` }),
        where?.lat != null ? el('span', { className: 'muted', textContent: `Map pin ${Number(where.lat).toFixed(5)}, ${Number(where.lng).toFixed(5)}` }) : el('span', { className: 'muted', textContent: 'No map pin — this alert stays on this page' }),
        meter,
        el('span', {
          className: `dispatcher-status ${a.dispatcher_status}`,
          textContent: dispatcherStatus(a),
        }),
        note,
        el('div', { className: 'actions' },
          el('button', { textContent: 'Confirm accident', onclick: review('confirmed') }),
          el('button', { textContent: 'False alarm', onclick: review('false_alarm') }))));
  }));
}

function dispatcherStatus(alert) {
  const states = {
    disabled: 'Dispatcher integration is not configured.',
    configuration_error: alert.dispatcher_error,
    missing_location: alert.dispatcher_error,
    sending: 'Sending to dispatcher…',
    sent: `On the ResQ-Sim map · incident ${alert.dispatcher_incident_id}. Priority ${priorityOf(alert.peak)}. Accept it, then assign an ambulance.`,
    failed: `Dispatcher delivery failed: ${alert.dispatcher_error}`,
  };
  return states[alert.dispatcher_status] || 'Dispatcher delivery status unavailable.';
}

// ---------- history ----------
async function fillHistory() {
  const all = await api('/alerts?limit=500');
  $('historyList').replaceChildren(...(all.length ? all.map((a) => el('div', { className: 'history-row' },
    el('img', { src: `/api/evidence/${a.snapshot}`, alt: '', loading: 'lazy' }),
    el('div', { className: 'grow' },
      el('strong', { textContent: a.camera_name.replace(/^\d+_/, '') }),
      el('div', { className: 'muted', textContent: new Date(a.created_at * 1000).toLocaleString() })),
    el('span', { textContent: `${Math.round(a.peak * 100)}% confidence` }),
    el('span', { className: `tag ${a.status}`, textContent: { new: 'Needs review', confirmed: 'Confirmed', false_alarm: 'False alarm' }[a.status] }),
    a.clip ? el('a', { href: `/api/evidence/${a.clip}`, target: '_blank', textContent: 'Watch clip' }) : el('span', { className: 'muted', textContent: 'No clip' }),
  )) : [el('p', { className: 'muted', textContent: 'No alerts yet.' })]));
}

// ---------- videos ----------
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function stat(label, value) {
  return el('div', { className: 'stat' }, el('b', { textContent: String(value) }), el('span', { textContent: label }));
}

async function refreshVideos() {
  const videos = await api('/videos');
  if (!videos.length) {
    $('videoList').replaceChildren(el('p', { className: 'muted', textContent: 'No recordings yet. Upload a clip above, set its location, then press Analyze.' }));
    return;
  }
  // Show each recording once: newest first, repeat uploads hidden.
  const seen = new Set();
  const unique = [...videos].sort((a, b) => b.modified - a.modified).filter((v) => {
    const key = `${v.name.replace(/^\d+_/, '')}|${v.bytes}`;
    return !seen.has(key) && seen.add(key);
  });
  $('videoList').replaceChildren(...unique.map((video) => {
    const progress = el('div', { className: 'muted', textContent: 'Not analyzing' });
    progress.dataset.progress = video.name;
    return el('div', { className: 'list-row' },
      el('div', { className: 'grow' },
        el('strong', { textContent: video.name.replace(/^\d+_/, '') }),
        el('div', { className: 'muted', textContent: `${formatBytes(video.bytes)} · ${new Date(video.modified * 1000).toLocaleString()}` }),
        progress),
      el('button', { className: 'primary', textContent: 'Analyze', onclick: (event) => startAnalysis(video, event.currentTarget) }),
      el('button', { textContent: 'Remove', onclick: () => removeVideo(video) }));
      }));
  paintVideoProgress();
}
async function removeVideo(video) {
  if (!confirm(`Delete ${video.name.replace(/^\d+_/, '')} from this computer? Its alerts are kept.`)) return;
  try {
    await api(`/videos/${encodeURIComponent(video.name)}`, { method: 'DELETE' });
    $('uploadError').textContent = '';
    $('videoStatus').textContent = 'Video removed.';
    await refreshCameras();
    await refreshVideos();
  } catch (err) { $('uploadError').textContent = err.message; }
}
async function startAnalysis(video, button) {
  const location = videoLocation();
  if (!location) {
    $('videoStatus').textContent = '';
    $('uploadError').textContent = 'Enter both incident coordinates before analyzing this uploaded video.';
    return;
  }
  if (button) {
    button.disabled = true;
    button.textContent = 'Starting…';
  }
  try {
    // One analysis at a time. Past alerts are kept when an old entry is removed.
    for (const c of state.cameras.filter((c) => String(c.source).startsWith('file:'))) {
      await api(`/cameras/${c.id}`, { method: 'DELETE' });
    }
    await api('/cameras', { method: 'POST', json: {
      name: video.name.replace(/^\d+_/, '').replace(/\.[^.]+$/, '').slice(0, 60), source: `file:${video.name}`, loop: false, ...location
    } });
    $('uploadError').textContent = '';
    $('videoStatus').textContent = 'Analysis started. Every part of the video is checked.';
    await refreshCameras();
    if (button) { button.disabled = false; button.textContent = 'Analyze'; }
    show('videos');
  } catch (err) {
    if (button) {
      button.disabled = false;
      button.textContent = 'Analyze';
    }
    $('videoStatus').textContent = '';
    $('uploadError').textContent = err.message;
  }
}

function readLocation(latId, lngId) {
  const lat = $(latId).value.trim();
  const lng = $(lngId).value.trim();
  if (!lat && !lng) return {};
  if (!lat || !lng) return null;
  const coordinates = { lat: Number(lat), lng: Number(lng) };
  if (!Number.isFinite(coordinates.lat) || coordinates.lat < -90 || coordinates.lat > 90
    || !Number.isFinite(coordinates.lng) || coordinates.lng < -180 || coordinates.lng > 180) return null;
  return coordinates;
}

const cameraLocation = () => readLocation('camLat', 'camLng');
const videoLocation = () => {
  const location = readLocation('videoLat', 'videoLng');
  return location && location.lat != null && location.lng != null ? location : null;
};

// ---------- cameras ----------
async function refreshCameras() {
  const cameras = await api('/cameras');
  state.cameras = cameras;
  renderWall();
  const production = cameras.filter((c) => !String(c.source).startsWith('file:'));
  $('camList').replaceChildren(...(production.length ? production : []).map((c) => el('div', { className: 'list-row' },
    el('span', { className: `kind ${String(c.source).startsWith('file:') ? 'upload' : ''}`, textContent: String(c.source).startsWith('file:') ? 'Upload' : 'Live' }),
    el('strong', { textContent: c.name }),
    el('span', { className: 'muted', textContent: c.lat == null ? 'No map location — alerts stay local' : `pin ${Number(c.lat).toFixed(5)}, ${Number(c.lng).toFixed(5)}` }),
    el('code', { textContent: c.source }),
    el('button', { textContent: c.enabled ? 'Pause' : 'Resume', onclick: async () => {
      await api(`/cameras/${c.id}`, { method: 'PATCH', json: { enabled: !c.enabled } });
      refreshCameras();
    } }),
    el('button', { textContent: 'Restart', onclick: async () => {
      await api(`/cameras/${c.id}`, { method: 'PATCH', json: { enabled: true } });
      refreshCameras();
    } }),
    el('button', { textContent: 'Remove', onclick: async () => {
      if (!confirm(`Remove ${c.name}? Past alerts are kept.`)) return;
      await api(`/cameras/${c.id}`, { method: 'DELETE' });
      refreshCameras();
    } }))));
  if (!production.length) {
    $('camList').replaceChildren(el('p', { className: 'muted', textContent: 'No production cameras yet. Add an RTSP stream or a webcam above.' }));
  }
}

async function loadSettings() {
  const s = await api('/settings');
  $('threshold').value = s.threshold;
  $('thrOut').textContent = s.threshold.toFixed(2);
  $('confirm').value = s.confirm;
  $('cooldown').value = s.cooldown_s;
  $('modelInfo').textContent = `Model: ${s.models.join(', ')} on ${s.device}`;
  $('saved').textContent = '';
}

function show(view) {
  state.view = view;
  document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== view; });
  document.querySelectorAll('[data-view]').forEach((b) => {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  if (view === 'alerts') refreshAlerts();
  if (view === 'history') fillHistory();
  if (view === 'settings') loadSettings();
  if (view === 'videos') refreshVideos();
}

// ---------- events ----------
$('sound').onclick = () => {
  state.audio = new AudioContext();
  window.Notification?.requestPermission();
  $('sound').textContent = 'Sound on';
};
$('banner').onclick = () => { $('banner').hidden = true; $('filter').value = 'new'; show('alerts'); };
$('gotoCameras').onclick = () => show('cameras');
document.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => show(b.dataset.view); });
$('filter').onchange = refreshAlerts;
$('threshold').oninput = () => { $('thrOut').textContent = Number($('threshold').value).toFixed(2); };

$('uploadVideo').onsubmit = async (e) => {
  e.preventDefault();
  const file = $('upload').files[0];
  if (!file) return;
  const body = new FormData();
  body.append('file', file);
  $('uploadError').textContent = '';
  $('videoStatus').textContent = 'Uploading…';
  try {
    const uploaded = await api('/videos', { method: 'POST', body });
    e.target.reset();
    await refreshVideos();
    if (videoLocation()) {
      $('videoStatus').textContent = 'Uploaded. Starting analysis…';
      await startAnalysis(uploaded);
    } else {
      $('videoStatus').textContent = 'Uploaded. Set the incident location, then press Analyze. The clip is scanned immediately.';
    }
  } catch (err) {
    $('videoStatus').textContent = '';
    $('uploadError').textContent = err.message;
  }
};

function fillSample(latId, lngId) {
  $(latId).value = '32.0836';
  $(lngId).value = '72.6711';
}
$('videoSample').onclick = () => fillSample('videoLat', 'videoLng');
$('camSample').onclick = () => fillSample('camLat', 'camLng');

$('addCamera').onsubmit = async (e) => {
  e.preventDefault();
  const source = $('camSource').value.trim();
  if (!source) { $('camError').textContent = 'Enter an RTSP stream URL or webcam source.'; return; }
  try {
    const location = cameraLocation();
    if (!location) throw new Error('Provide both camera coordinates, or clear both fields.');
    await api('/cameras', { method: 'POST', json: {
      name: $('camName').value, source, loop: false, ...location
    } });
    e.target.reset();
    $('camError').textContent = '';
    await refreshCameras();
    show('live');
  } catch (err) { $('camError').textContent = err.message; }
};

$('settings').onsubmit = async (e) => {
  e.preventDefault();
  await api('/settings', { method: 'PUT', json: {
    threshold: Number($('threshold').value), confirm: Number($('confirm').value), cooldown_s: Number($('cooldown').value) } });
  $('saved').textContent = 'Saved.';
};

start();
