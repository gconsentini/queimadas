// Probability of active fire per grid cell for today and the next two days.
//
// A logistic regression re-trained on every refresh from the last week of INPE
// hotspots and the matching Open-Meteo weather:
//
//   P(fire in cell c on day t) = σ(β · x)
//   x = [1, fire(c, t-1), fire(neighbours, t-1), older fire activity,
//        downwind pressure, weather danger, danger × fire(c), danger × fire(neighbours)]
//
// - "downwind pressure" weights neighbouring fires by how well the wind on day t
//   blows from them towards the cell (directional spread);
// - "weather danger" is the fire danger index for day t (forecast for future days).
//
// The model is back-tested on yesterday (trained only on earlier days) and its AUC
// is reported next to a persistence baseline (fire yesterday ⇒ fire today).
import { config } from '../config.js';
import { bilinear, clamp } from '../lib/geo.js';
import { fireDanger } from './fireDanger.js';

const DAY = 86400000;
const NEIGHBOURS = [
  [-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1],
];

export function riskGrid(bbox, step) {
  const rows = Math.ceil((bbox.north - bbox.south) / step);
  const cols = Math.ceil((bbox.east - bbox.west) / step);
  return {
    rows,
    cols,
    step,
    bbox,
    center: (r, c) => [bbox.south + (r + 0.5) * step, bbox.west + (c + 0.5) * step],
    cellOf: (lat, lon) => {
      const r = Math.floor((lat - bbox.south) / step);
      const c = Math.floor((lon - bbox.west) / step);
      return r >= 0 && r < rows && c >= 0 && c < cols ? r * cols + c : -1;
    },
  };
}

export const startOfUtcDay = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

// ---------- linear algebra / statistics helpers ----------

function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    [M[col], M[piv]] = [M[piv], M[col]];
    const p = M[col][col] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col] / p;
      for (let k = col; k <= n; k++) M[r][k] -= f * M[col][k];
    }
  }
  return M.map((row, i) => row[n] / (row[i] || 1e-12));
}

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/** L2-regularised logistic regression fitted with Newton-Raphson (IRLS). */
export function fitLogistic(X, y, { lambda = 1, iterations = 30 } = {}) {
  const d = X[0].length;
  let beta = new Array(d).fill(0);
  for (let it = 0; it < iterations; it++) {
    const grad = new Array(d).fill(0);
    const H = Array.from({ length: d }, () => new Array(d).fill(0));
    for (let n = 0; n < X.length; n++) {
      const x = X[n];
      const p = sigmoid(x.reduce((s, v, k) => s + v * beta[k], 0));
      const w = p * (1 - p);
      for (let a = 0; a < d; a++) {
        grad[a] += (y[n] - p) * x[a];
        for (let b = a; b < d; b++) H[a][b] += w * x[a] * x[b];
      }
    }
    for (let a = 0; a < d; a++) {
      for (let b = 0; b < a; b++) H[a][b] = H[b][a];
      if (a > 0) {
        grad[a] -= lambda * beta[a];
        H[a][a] += lambda;
      }
      H[a][a] += 1e-9;
    }
    const delta = solve(H, grad);
    beta = beta.map((v, k) => v + delta[k]);
    if (Math.max(...delta.map(Math.abs)) < 1e-6) break;
  }
  return beta;
}

export const predict = (beta, x) => sigmoid(x.reduce((s, v, k) => s + v * beta[k], 0));

/** Area under the ROC curve (Mann–Whitney U). */
export function auc(scores, labels) {
  const idx = scores.map((s, i) => i).sort((a, b) => scores[a] - scores[b]);
  let rankSum = 0;
  let pos = 0;
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && scores[idx[j + 1]] === scores[idx[i]]) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) if (labels[idx[k]]) {
      rankSum += avgRank;
      pos++;
    }
    i = j + 1;
  }
  const neg = labels.length - pos;
  if (!pos || !neg) return null;
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

/** Fraction of actual fire cells found among the top-k scored cells (k = #actual). */
export function precisionAtK(scores, labels) {
  const k = labels.filter(Boolean).length;
  if (!k) return null;
  const top = scores.map((s, i) => i).sort((a, b) => scores[b] - scores[a]).slice(0, k);
  return top.filter((i) => labels[i]).length / k;
}

// ---------- feature construction ----------

/**
 * Builds the per-cell daily danger grid for `dayStart` from the weather field.
 * `dryDaysAt(nodeIdx)` returns days without rain at a weather node.
 */
function dangerGrid(grid, field, dayStart, dryDaysAt) {
  const nodeDanger = field.grid.nodes.map((n, k) => {
    const s = field.nodeDaily(k, dayStart);
    return s ? fireDanger({ ...s, daysNoRain: dryDaysAt(k) }) : null;
  });
  const out = new Float64Array(grid.rows * grid.cols);
  for (let r = 0; r < grid.rows; r++)
    for (let c = 0; c < grid.cols; c++) {
      const [lat, lon] = grid.center(r, c);
      out[r * grid.cols + c] = bilinear(field.grid, lat, lon, (i, j) => nodeDanger[i * field.grid.lons.length + j]) ?? 0;
    }
  return out;
}

function windGrid(grid, field, dayStart) {
  const out = new Array(grid.rows * grid.cols);
  for (let r = 0; r < grid.rows; r++)
    for (let c = 0; c < grid.cols; c++) {
      const [lat, lon] = grid.center(r, c);
      // Daytime (local afternoon ≈ 15–21 UTC) wind matters most for spread.
      out[r * grid.cols + c] = field.meanWind(lat, lon, new Date(dayStart.getTime() + 15 * 3600000), 6);
    }
  return out;
}

function features(grid, counts, t, danger, wind) {
  const { rows, cols, step } = grid;
  const prev = counts[t - 1];
  const X = new Array(rows * cols);
  const cellKm = step * 111;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const k = r * cols + c;
      let neigh = 0;
      let downwind = 0;
      const w = wind[k];
      for (const [dr, dc] of NEIGHBOURS) {
        const rr = r + dr;
        const cc = c + dc;
        if (rr < 0 || rr >= rows || cc < 0 || cc >= cols) continue;
        const n = prev[rr * cols + cc];
        if (!n) continue;
        neigh += n;
        if (w && w.speed > 0) {
          // Unit vector from neighbour to this cell vs. direction the wind blows to.
          const len = Math.hypot(dr, dc);
          const align = (-dc * w.u + -dr * w.v) / (len * w.speed);
          if (align > 0) downwind += n * align * clamp((w.speed * 24 * 0.05) / cellKm + 0.2);
        }
      }
      let older = 0;
      for (let back = 2; back <= t; back++) older += (counts[t - back]?.[k] ?? 0) * Math.exp(-(back - 1) / 2);
      const f1 = Math.log1p(prev[k]);
      const n1 = Math.log1p(neigh);
      const g = danger[k];
      X[k] = [1, f1, n1, Math.log1p(older), Math.log1p(downwind), g, g * f1, g * n1];
    }
  return X;
}

// ---------- main entry point ----------

/**
 * @param hotspots deduplicated hotspots for the history window
 * @param field    WeatherField with past + forecast days
 * @param now      reference time
 */
export function forecastIgnition(hotspots, field, now = new Date(), { bbox = config.bbox, step = config.riskStep, historyDays = config.fireHistoryDays } = {}) {
  const grid = riskGrid(bbox, step);
  const size = grid.rows * grid.cols;
  const today = startOfUtcDay(now);
  const day0 = new Date(today.getTime() - (historyDays - 1) * DAY);
  const dayStart = (t) => new Date(day0.getTime() + t * DAY);
  const T = historyDays; // index of today = T - 1

  // Fire counts per day and cell, plus INPE's days-without-rain per weather node.
  const counts = Array.from({ length: T }, () => new Float64Array(size));
  const nodeDry = new Map();
  for (const h of hotspots) {
    const t = Math.floor((Date.parse(h.time) - day0.getTime()) / DAY);
    const k = grid.cellOf(h.lat, h.lon);
    if (t < 0 || t >= T || k < 0) continue;
    counts[t][k]++;
    if (h.daysNoRain != null && t >= T - 3) {
      const i = Math.round((h.lat - field.grid.lats[0]) / field.grid.step);
      const j = Math.round((h.lon - field.grid.lons[0]) / field.grid.step);
      const key = i * field.grid.lons.length + j;
      if (!nodeDry.has(key)) nodeDry.set(key, []);
      nodeDry.get(key).push(h.daysNoRain);
    }
  }
  const inpeDry = new Map([...nodeDry].map(([k, v]) => [k, v.sort((a, b) => a - b)[Math.floor(v.length / 2)]]));
  const dryDaysFor = (t) => (nodeIdx) => {
    const fromWeather = field.nodeDryDays(nodeIdx, dayStart(t));
    const fromInpe = inpeDry.get(nodeIdx);
    const extra = Math.max(0, t - (T - 1)); // days into the future
    const base = fromInpe != null ? Math.max(fromInpe + extra, fromWeather.days) : fromWeather.complete ? fromWeather.days : Math.max(fromWeather.days, 10);
    return base;
  };

  // Cells near any recent fire: the region where the model is trained and evaluated.
  const active = new Uint8Array(size);
  for (let t = 0; t < T; t++)
    for (let k = 0; k < size; k++)
      if (counts[t][k]) {
        const r = Math.floor(k / grid.cols);
        const c = k % grid.cols;
        for (let dr = -2; dr <= 2; dr++)
          for (let dc = -2; dc <= 2; dc++) {
            const rr = r + dr;
            const cc = c + dc;
            if (rr >= 0 && rr < grid.rows && cc >= 0 && cc < grid.cols) active[rr * grid.cols + cc] = 1;
          }
      }

  const cache = new Map();
  const featuresFor = (t, countsArr) => {
    const danger = dangerGrid(grid, field, dayStart(t), dryDaysFor(t));
    const wind = windGrid(grid, field, dayStart(t));
    return { X: features(grid, countsArr, t, danger, wind), danger };
  };
  const histFeatures = (t) => {
    if (!cache.has(t)) cache.set(t, featuresFor(t, counts));
    return cache.get(t);
  };
  const dataset = (days) => {
    const X = [];
    const y = [];
    for (const t of days) {
      const { X: Xt } = histFeatures(t);
      for (let k = 0; k < size; k++) if (active[k]) {
        X.push(Xt[k]);
        y.push(counts[t][k] > 0 ? 1 : 0);
      }
    }
    return { X, y };
  };

  // Complete past days usable as targets (need the previous day + weather).
  const fullDays = [];
  for (let t = 1; t < T - 1; t++) if (field.nodeDaily(field.sampleNode, dayStart(t))) fullDays.push(t);

  let metrics = null;
  if (fullDays.length >= 2) {
    const testDay = fullDays.at(-1);
    const train = dataset(fullDays.slice(0, -1));
    const test = dataset([testDay]);
    if (train.y.some(Boolean) && test.y.some(Boolean)) {
      const beta = fitLogistic(train.X, train.y);
      const scores = test.X.map((x) => predict(beta, x));
      const persistence = test.X.map((x) => x[1] * 10 + x[2]);
      metrics = {
        testDay: dayStart(testDay).toISOString().slice(0, 10),
        trainDays: fullDays.length - 1,
        auc: auc(scores, test.y),
        baselineAuc: auc(persistence, test.y),
        precisionAtK: precisionAtK(scores, test.y),
        baselinePrecisionAtK: precisionAtK(persistence, test.y),
        cellsEvaluated: test.y.length,
        fireCells: test.y.filter(Boolean).length,
      };
    }
  }

  if (!fullDays.length) return { grid: gridInfo(grid), days: [], metrics: null, coefficients: null };
  const all = dataset(fullDays);
  const beta = fitLogistic(all.X, all.y);

  // Forecast days: today (T-1), tomorrow (T), day after (T+1).
  const hoursElapsed = Math.max((now.getTime() - today.getTime()) / 3600000, 1);
  const scaledToday = counts[T - 1].map((n) => n * Math.min(3, 24 / Math.max(hoursElapsed, 8)));
  const extCounts = [...counts.slice(0, T - 1), scaledToday];
  const fireCells = counts.flatMap((arr) => [...arr].filter((n) => n > 0));
  const meanFireCount = fireCells.length ? fireCells.reduce((a, b) => a + b, 0) / fireCells.length : 1;

  const days = [];
  for (let t = T - 1; t <= T + 1; t++) {
    if (!field.nodeDaily(field.sampleNode, dayStart(t))) break;
    const { X, danger } = featuresFor(t, extCounts);
    // The model is only trained near recent fire activity; elsewhere it would just
    // return its intercept, so those cells get no prediction.
    const probs = X.map((x, k) => (active[k] ? predict(beta, x) : 0));
    if (t >= T) extCounts[t] = probs.map((p) => p * meanFireCount);
    const cells = [];
    for (let k = 0; k < size; k++) {
      if (probs[k] < 0.02) continue; // keep the payload small; the map treats missing cells as ~0
      const [lat, lon] = grid.center(Math.floor(k / grid.cols), k % grid.cols);
      cells.push([+lat.toFixed(3), +lon.toFixed(3), +probs[k].toFixed(3), +danger[k].toFixed(2)]);
    }
    days.push({ date: dayStart(t).toISOString().slice(0, 10), offset: t - (T - 1), cells });
  }

  return {
    grid: gridInfo(grid),
    days,
    metrics,
    coefficients: Object.fromEntries(
      ['intercept', 'fireYesterday', 'fireNeighbours', 'olderActivity', 'downwindPressure', 'weatherDanger', 'danger×fire', 'danger×neighbours'].map((n, i) => [n, +beta[i].toFixed(3)]),
    ),
  };
}

function gridInfo(grid) {
  return { step: grid.step, rows: grid.rows, cols: grid.cols, bbox: grid.bbox };
}
