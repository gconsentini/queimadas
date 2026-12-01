const R = 6371; // Earth radius, km
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Point reached travelling `distKm` from (lat, lon) along compass `bearingDeg`. */
export function destination(lat, lon, bearingDeg, distKm) {
  const d = distKm / R;
  const b = rad(bearingDeg);
  const φ1 = rad(lat);
  const λ1 = rad(lon);
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(d) + Math.cos(φ1) * Math.sin(d) * Math.cos(b));
  const λ2 = λ1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(φ1), Math.cos(d) - Math.sin(φ1) * Math.sin(φ2));
  return [deg(φ2), deg(λ2)];
}

/**
 * Meteorological wind direction is where the wind comes FROM.
 * Returns the u (east) / v (north) components of the vector the air moves along.
 */
export function windToUV(speed, dirFromDeg) {
  const b = rad(dirFromDeg);
  return { u: -speed * Math.sin(b), v: -speed * Math.cos(b) };
}

export function uvToWind(u, v) {
  const speed = Math.hypot(u, v);
  const dirFrom = (deg(Math.atan2(-u, -v)) + 360) % 360;
  return { speed, dirFrom };
}

/** Nodes of a regular lat/lon grid covering the bbox, row-major from south-west. */
export function gridNodes(bbox, step) {
  const lats = [];
  const lons = [];
  for (let la = bbox.south; la <= bbox.north + 1e-9; la += step) lats.push(+la.toFixed(4));
  for (let lo = bbox.west; lo <= bbox.east + 1e-9; lo += step) lons.push(+lo.toFixed(4));
  const nodes = [];
  for (let i = 0; i < lats.length; i++) for (let j = 0; j < lons.length; j++) nodes.push({ i, j, lat: lats[i], lon: lons[j] });
  return { lats, lons, step, nodes };
}

/**
 * Bilinear interpolation over a regular grid.
 * `valueAt(i, j)` returns the value at node (i, j); null/undefined values are skipped.
 */
export function bilinear(grid, lat, lon, valueAt) {
  const { lats, lons, step } = grid;
  const fi = Math.min(Math.max((lat - lats[0]) / step, 0), lats.length - 1);
  const fj = Math.min(Math.max((lon - lons[0]) / step, 0), lons.length - 1);
  const i0 = Math.floor(fi);
  const j0 = Math.floor(fj);
  const i1 = Math.min(i0 + 1, lats.length - 1);
  const j1 = Math.min(j0 + 1, lons.length - 1);
  const di = fi - i0;
  const dj = fj - j0;
  let sum = 0;
  let wsum = 0;
  for (const [i, j, w] of [
    [i0, j0, (1 - di) * (1 - dj)],
    [i0, j1, (1 - di) * dj],
    [i1, j0, di * (1 - dj)],
    [i1, j1, di * dj],
  ]) {
    const v = valueAt(i, j);
    if (v == null || Number.isNaN(v) || w === 0) continue;
    sum += v * w;
    wsum += w;
  }
  return wsum > 0 ? sum / wsum : null;
}

export function inBbox(bbox, lat, lon) {
  return lat >= bbox.south && lat <= bbox.north && lon >= bbox.west && lon <= bbox.east;
}

/** Deterministic PRNG (mulberry32) so model runs are reproducible. */
export function rng(seed = 42) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.gauss = () => {
    const u = next() || 1e-12;
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
  };
  return next;
}

export const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
