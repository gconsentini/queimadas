// Lagrangian smoke dispersion forecast.
//
// Every active fire cluster emits PM2.5 at a rate proportional to its fire
// radiative power (FRP), using a smoke emission coefficient of ~0.02 kg/MJ
// (Ichoku & Kaufman, 2005). Emission is released as particles that are advected
// by the forecast wind (mostly 850 hPa, where smoke plumes travel, blended with
// surface wind), spread by turbulent diffusion, and removed over time
// (deposition / vertical dilution). Concentrations are estimated by dividing the
// particle mass in each grid cell by the cell volume up to the mixing height.
//
// The result is a rough estimate of the smoke contribution to surface PM2.5 and,
// above all, of where the plumes are heading in the next 48 hours.
import { config } from '../config.js';
import { destination, rng } from '../lib/geo.js';
import { riskGrid } from './ignition.js';

const EMISSION_KG_PER_MJ = 0.02;
const DIURNAL_MEAN = 0.4; // mean FRP / peak FRP over a day
const FIRE_HALF_LIFE_H = 24; // active fires decay as they are forecast forward
const REMOVAL_HALF_LIFE_H = 30;
const MIXING_HEIGHT_M = 1500;
const SPIN_UP_H = 12; // smoke already in the air: simulate the recent past first
const DIFFUSION_KM_PER_SQRT_H = 6;
const BLEND_850 = 0.7;
export const SNAPSHOT_HOURS = [0, 3, 6, 12, 18, 24, 36, 48];

/**
 * @param clusters fire clusters (last 24h), with frp in MW
 * @param field    WeatherField
 * @param points   locations to produce hourly smoke series for (e.g. cities)
 */
export function forecastSmoke(clusters, field, points = [], now = new Date(), opts = {}) {
  const { bbox = config.bbox, step = config.riskStep, horizon = 48, maxParticles = 30000, seed = 7 } = opts;
  const grid = riskGrid(bbox, step);
  const random = rng(seed);
  const cellAreaM2 = (lat) => (step * 111e3) * (step * 111e3 * Math.cos((lat * Math.PI) / 180));
  const sources = clusters.filter((c) => c.frp > 0);
  const totalFrp = sources.reduce((a, c) => a + c.frp, 0);
  const snapshots = new Map(SNAPSHOT_HOURS.filter((h) => h <= horizon).map((h) => [h, new Float64Array(grid.rows * grid.cols)]));
  const pointSeries = points.map(() => new Array(horizon + 1).fill(0));
  const pointCells = points.map((p) => grid.cellOf(p.lat, p.lon));
  if (!sources.length || !field.ready) return finish();

  // Particles are released every hour; each carries the mass emitted in that hour.
  const releasesPerHour = Math.max(1, Math.floor(maxParticles / ((horizon + SPIN_UP_H) * sources.length)));
  const particles = [];
  const decay = Math.pow(0.5, 1 / REMOVAL_HALF_LIFE_H);

  for (let h = -SPIN_UP_H; h <= horizon; h++) {
    const time = new Date(now.getTime() + h * 3600000);

    // 1. Emit.
    if (h < horizon && particles.length < maxParticles * 1.2) {
      for (const s of sources) {
        const frpMW = s.frp * DIURNAL_MEAN * Math.pow(0.5, Math.max(h, 0) / FIRE_HALF_LIFE_H);
        const kgPerHour = frpMW * 3600 * EMISSION_KG_PER_MJ; // MW·s = MJ
        const share = Math.min(releasesPerHour, Math.max(1, Math.round((releasesPerHour * s.frp * sources.length) / totalFrp)));
        for (let k = 0; k < share; k++) {
          particles.push({ lat: s.lat + random.gauss() * 0.02, lon: s.lon + random.gauss() * 0.02, ug: (kgPerHour * 1e9) / share });
        }
      }
    }

    // 2. Record concentrations.
    if (h >= 0) {
      const conc = new Float64Array(grid.rows * grid.cols);
      for (const p of particles) {
        const k = grid.cellOf(p.lat, p.lon);
        if (k >= 0) conc[k] += p.ug;
      }
      for (let k = 0; k < conc.length; k++) {
        if (!conc[k]) continue;
        const lat = bbox.south + (Math.floor(k / grid.cols) + 0.5) * step;
        conc[k] /= cellAreaM2(lat) * MIXING_HEIGHT_M; // µg/m³
      }
      if (snapshots.has(h)) snapshots.set(h, conc);
      pointCells.forEach((k, i) => {
        if (k >= 0) pointSeries[i][h] = +conc[k].toFixed(1);
      });
    }

    // 3. Advect, diffuse and decay.
    if (h === horizon) break;
    for (let n = particles.length - 1; n >= 0; n--) {
      const p = particles[n];
      const w10 = field.wind(p.lat, p.lon, time, '10m');
      const w850 = field.wind(p.lat, p.lon, time, '850hPa') ?? w10;
      if (!w10) {
        particles.splice(n, 1);
        continue;
      }
      const u = BLEND_850 * w850.u + (1 - BLEND_850) * w10.u;
      const v = BLEND_850 * w850.v + (1 - BLEND_850) * w10.v;
      const dist = Math.hypot(u, v); // km in one hour
      let [lat, lon] = dist > 0 ? destination(p.lat, p.lon, (Math.atan2(u, v) * 180) / Math.PI, dist) : [p.lat, p.lon];
      [lat, lon] = destination(lat, lon, random() * 360, Math.abs(random.gauss()) * DIFFUSION_KM_PER_SQRT_H);
      p.lat = lat;
      p.lon = lon;
      p.ug *= decay;
      const margin = 3;
      if (lat < bbox.south - margin || lat > bbox.north + margin || lon < bbox.west - margin || lon > bbox.east + margin) particles.splice(n, 1);
    }
  }
  return finish();

  function finish() {
    return {
      grid: { step, rows: grid.rows, cols: grid.cols, bbox },
      sources: sources.length,
      snapshots: [...snapshots].map(([hours, conc]) => {
        const cells = [];
        for (let k = 0; k < conc.length; k++) {
          if (conc[k] < 1) continue; // µg/m³
          const [lat, lon] = grid.center(Math.floor(k / grid.cols), k % grid.cols);
          cells.push([+lat.toFixed(3), +lon.toFixed(3), +conc[k].toFixed(1)]);
        }
        return { hours, time: new Date(now.getTime() + hours * 3600000).toISOString(), cells };
      }),
      points: points.map((p, i) => ({ id: p.id, series: pointSeries[i] })),
    };
  }
}
