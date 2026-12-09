const config = require('../config');
const { haversineM, polylineLengthM } = require('./geo');

/**
 * Get a driving route between two points.
 * Uses OSRM (OpenStreetMap roads). If OSRM is unreachable, falls back to a
 * straight line so the simulation never blocks on the network.
 * Returns { points: [[lat,lng],...], distanceM, durationS, source }
 */
async function getRoute(from, to) {
  try {
    const url =
      `${config.osrmUrl}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}` +
      `?overview=full&geometries=geojson`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), config.osrmTimeoutMs);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
    const data = await res.json();
    if (data.code !== 'Ok' || !data.routes?.length) throw new Error(`OSRM code ${data.code}`);
    const r = data.routes[0];
    const points = r.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
    return { points, distanceM: r.distance, durationS: r.duration, source: 'osrm' };
  } catch (err) {
    return straightLine(from, to);
  }
}

function straightLine(from, to) {
  const points = [
    [from.lat, from.lng],
    [to.lat, to.lng],
  ];
  // Roads are longer than a straight line; apply a typical detour factor.
  const distanceM = haversineM(from, to) * 1.3;
  const durationS = distanceM / ((50 * 1000) / 3600);
  return { points, distanceM, durationS, source: 'straight-line' };
}

module.exports = { getRoute, straightLine, polylineLengthM };
