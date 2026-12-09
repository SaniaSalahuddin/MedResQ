const R = 6371000; // earth radius in metres
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

function haversineM(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function bearing(a, b) {
  const y = Math.sin(toRad(b.lng - a.lng)) * Math.cos(toRad(b.lat));
  const x =
    Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
    Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lng - a.lng));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

// points: [[lat,lng],...]. Returns { lat, lng, heading } at `distM` along the line.
function pointAlong(points, distM) {
  if (!points.length) return null;
  if (points.length === 1 || distM <= 0) {
    const [lat, lng] = points[0];
    return { lat, lng, heading: 0 };
  }
  let remaining = distM;
  for (let i = 0; i < points.length - 1; i++) {
    const a = { lat: points[i][0], lng: points[i][1] };
    const b = { lat: points[i + 1][0], lng: points[i + 1][1] };
    const seg = haversineM(a, b);
    if (remaining <= seg && seg > 0) {
      const t = remaining / seg;
      return {
        lat: a.lat + (b.lat - a.lat) * t,
        lng: a.lng + (b.lng - a.lng) * t,
        heading: bearing(a, b),
      };
    }
    remaining -= seg;
  }
  const last = points[points.length - 1];
  const prev = points[points.length - 2];
  return {
    lat: last[0],
    lng: last[1],
    heading: bearing({ lat: prev[0], lng: prev[1] }, { lat: last[0], lng: last[1] }),
  };
}

function polylineLengthM(points) {
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    total += haversineM(
      { lat: points[i][0], lng: points[i][1] },
      { lat: points[i + 1][0], lng: points[i + 1][1] }
    );
  }
  return total;
}

// Store polylines as a flat [lat,lng,lat,lng,...] array: smaller, and works on databases
// that do not support nested arrays.
function flatten(points) {
  const out = [];
  for (const [lat, lng] of points) out.push(lat, lng);
  return out;
}
function unflatten(flat) {
  const out = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
  return out;
}

module.exports = { haversineM, bearing, pointAlong, polylineLengthM, flatten, unflatten };
