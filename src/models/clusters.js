// Groups individual satellite hotspots into fire events.
// Hotspots within `linkKm` of each other (transitively) form one cluster.
import { haversineKm } from '../lib/geo.js';

/** Removes repeated detections of the same pixel (e.g. GOES every 10 min) within a UTC day. */
export function dedupeDaily(hotspots, decimals = 2) {
  const seen = new Set();
  const out = [];
  for (const h of hotspots) {
    const key = `${h.time.slice(0, 10)}|${h.lat.toFixed(decimals)}|${h.lon.toFixed(decimals)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(h);
  }
  return out;
}

export function clusterHotspots(hotspots, linkKm = 5) {
  const cell = linkKm / 111; // degrees, conservative for lon at these latitudes
  const buckets = new Map();
  const keyOf = (a, b) => `${a}|${b}`;
  hotspots.forEach((h, idx) => {
    const k = keyOf(Math.floor(h.lat / cell), Math.floor(h.lon / cell));
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(idx);
  });

  const parent = hotspots.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  hotspots.forEach((h, idx) => {
    const ci = Math.floor(h.lat / cell);
    const cj = Math.floor(h.lon / cell);
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++)
        for (const other of buckets.get(keyOf(ci + di, cj + dj)) ?? []) {
          if (other <= idx) continue;
          const o = hotspots[other];
          if (haversineKm(h.lat, h.lon, o.lat, o.lon) <= linkKm) union(idx, other);
        }
  });

  const groups = new Map();
  hotspots.forEach((h, idx) => {
    const r = find(idx);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(h);
  });

  return [...groups.values()].map(summarise).sort((a, b) => b.frp - a.frp);
}

function summarise(members) {
  // FRP is reported per detection and the same fire is seen by several satellites,
  // so the cluster's radiative power is the largest total from any single overpass.
  const passes = new Map();
  let wLat = 0;
  let wLon = 0;
  let wSum = 0;
  let first = members[0].time;
  let last = members[0].time;
  const dry = [];
  for (const m of members) {
    const pass = `${m.satellite}|${m.time}`;
    passes.set(pass, (passes.get(pass) ?? 0) + (m.frp ?? 0));
    const w = 1 + (m.frp ?? 0);
    wLat += m.lat * w;
    wLon += m.lon * w;
    wSum += w;
    if (m.time < first) first = m.time;
    if (m.time > last) last = m.time;
    if (m.daysNoRain != null) dry.push(m.daysNoRain);
  }
  const lat = wLat / wSum;
  const lon = wLon / wSum;
  const radiusKm = Math.max(0.5, ...members.map((m) => haversineKm(lat, lon, m.lat, m.lon)));
  dry.sort((a, b) => a - b);
  const top = members.reduce((a, b) => ((b.frp ?? 0) > (a.frp ?? 0) ? b : a));
  return {
    id: `${lat.toFixed(3)},${lon.toFixed(3)}`,
    lat,
    lon,
    detections: members.length,
    frp: Math.max(...passes.values()),
    radiusKm,
    firstSeen: first,
    lastSeen: last,
    municipality: top.municipality,
    state: top.state,
    biome: top.biome,
    daysNoRain: dry.length ? dry[Math.floor(dry.length / 2)] : null,
  };
}
