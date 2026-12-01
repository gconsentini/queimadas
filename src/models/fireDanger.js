// Fire weather danger index.
//
// A transparent, physically-motivated index in [0, 1] combining the factors that
// control how easily vegetation ignites and burns:
//   - atmospheric dryness (relative humidity), heat, and wind (oxygen supply / spread)
//   - accumulated drought (days without rain, as reported by INPE at each hotspot)
//   - recent rain, which suppresses fire for a while
// It also reports the classic Angström index (I = RH/20 + (27 - T)/10, I < 2.5 ⇒ fire likely)
// for reference.
import { clamp } from '../lib/geo.js';

export function angstrom(tempC, rh) {
  return rh / 20 + (27 - tempC) / 10;
}

/**
 * @param {object} w daily summary: { tMax, rhMin, windMax (km/h), precip (mm), daysNoRain }
 * @returns {number} danger in [0, 1]
 */
export function fireDanger({ tMax, rhMin, windMax, precip = 0, daysNoRain = 10 }) {
  if (tMax == null || rhMin == null) return null;
  const dryness = clamp((70 - rhMin) / 50); // RH 20% → 1, RH 70% → 0
  const heat = clamp((tMax - 24) / 14); // 24°C → 0, 38°C → 1
  const wind = clamp((windMax ?? 0) / 35); // 35 km/h → 1
  const drought = clamp((daysNoRain ?? 10) / 40); // 40 dry days → 1
  const rainSuppression = Math.exp(-(precip ?? 0) / 6); // 6 mm cuts danger to 37%
  return clamp(rainSuppression * (0.35 * dryness + 0.2 * heat + 0.15 * wind + 0.3 * drought));
}

export function dangerClass(d) {
  if (d == null) return 'unknown';
  if (d < 0.2) return 'low';
  if (d < 0.4) return 'moderate';
  if (d < 0.6) return 'high';
  if (d < 0.8) return 'very-high';
  return 'extreme';
}

/**
 * Summarises an hourly weather series into a 24h window starting at `startIdx`.
 */
export function dailySummary(series, startIdx, hours = 24) {
  const slice = (v) => (series[v] ?? []).slice(startIdx, startIdx + hours).filter((x) => x != null);
  const t = slice('temperature_2m');
  const rh = slice('relative_humidity_2m');
  const ws = slice('wind_speed_10m');
  const pr = slice('precipitation');
  if (!t.length || !rh.length) return null;
  return {
    tMax: Math.max(...t),
    rhMin: Math.min(...rh),
    windMax: ws.length ? Math.max(...ws) : 0,
    precip: pr.reduce((a, b) => a + b, 0),
  };
}
