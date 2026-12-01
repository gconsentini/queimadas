// Short-term spread forecast for active fire clusters.
//
// Each fire is modelled as an elliptical front (Anderson, 1983) growing downwind:
//   - head rate of spread grows exponentially with wind and linearly with fire danger,
//     scaled by a fuel factor per biome (closed Amazon forest burns slowly in the
//     understory; pasture and cerrado grasses burn fast);
//   - the length-to-breadth ratio depends on mid-flame wind speed;
//   - fires only spread actively during part of the day (diurnal factor).
// This is a heuristic model, intended to show direction and order of magnitude.
import { destination, clamp } from '../lib/geo.js';
import { fireDanger } from './fireDanger.js';

const FUEL_FACTOR = { Amazônia: 0.35, Cerrado: 1.0, Pantanal: 0.8, Caatinga: 0.6 };
const DIURNAL_ACTIVE = 0.5;
export const HORIZONS = [6, 12, 24];

/** Anderson (1983) length-to-breadth ratio; wind in km/h at 10 m. */
export function lengthToBreadth(wind10Kmh) {
  const midflameMph = wind10Kmh * 0.4 * 0.621;
  const lb = 0.936 * Math.exp(0.2566 * midflameMph) + 0.461 * Math.exp(-0.1548 * midflameMph) - 0.397;
  return clamp(lb, 1, 8);
}

/** Head-fire rate of spread in km/h. */
export function headRos(windKmh, danger, biome) {
  const fuel = FUEL_FACTOR[biome] ?? 0.7;
  return fuel * (0.05 + 0.6 * danger) * Math.exp(0.045 * windKmh);
}

/** Ellipse polygon for a fire that has travelled `headKm` from its origin. */
export function spreadEllipse(lat, lon, headKm, lb, dirToDeg, baseRadiusKm, points = 36) {
  const root = Math.sqrt(lb * lb - 1);
  const hb = lb > 1 ? (lb + root) / (lb - root) : 1; // head-to-back ratio
  const backKm = headKm / hb;
  const a = (headKm + backKm) / 2 + baseRadiusKm; // semi-major
  const b = (headKm + backKm) / (2 * lb) + baseRadiusKm; // semi-minor
  const [cLat, cLon] = destination(lat, lon, dirToDeg, (headKm - backKm) / 2);
  const ring = [];
  for (let k = 0; k < points; k++) {
    const t = (2 * Math.PI * k) / points;
    const along = a * Math.cos(t);
    const across = b * Math.sin(t);
    const dist = Math.hypot(along, across);
    const bearing = dirToDeg + (Math.atan2(across, along) * 180) / Math.PI;
    ring.push(destination(cLat, cLon, bearing, dist).map((x) => +x.toFixed(4)));
  }
  return ring;
}

/**
 * @param clusters output of clusterHotspots()
 * @param field    WeatherField
 * @param now      forecast start
 */
export function forecastSpread(clusters, field, now = new Date()) {
  return clusters.map((c) => {
    const out = { ...c, horizons: [] };
    const tMax = field.sample('temperature_2m', c.lat, c.lon, now);
    const rh = field.sample('relative_humidity_2m', c.lat, c.lon, now);
    for (const h of HORIZONS) {
      const w = field.meanWind(c.lat, c.lon, now, h);
      if (!w || tMax == null || rh == null) continue;
      let precip = 0;
      for (let k = 0; k < h; k++) precip += field.sample('precipitation', c.lat, c.lon, new Date(now.getTime() + k * 3600000)) ?? 0;
      const danger = fireDanger({ tMax, rhMin: rh, windMax: w.speed, precip: (precip * 24) / h, daysNoRain: c.daysNoRain ?? 10 });
      const ros = headRos(w.speed, danger, c.biome);
      const headKm = ros * h * DIURNAL_ACTIVE;
      const lb = lengthToBreadth(w.speed);
      const dirTo = (w.dirFrom + 180) % 360;
      out.horizons.push({
        hours: h,
        headKm: +headKm.toFixed(2),
        rosKmh: +ros.toFixed(3),
        danger: +danger.toFixed(2),
        windKmh: +w.speed.toFixed(1),
        windFrom: Math.round(w.dirFrom),
        polygon: spreadEllipse(c.lat, c.lon, headKm, lb, dirTo, c.radiusKm),
      });
    }
    return out;
  });
}
