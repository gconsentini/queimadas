/* global L */
import { VectorMap, decodeGeo } from './vectormap.js';
import { FlowLayer } from './flow.js';

const $ = (sel) => document.querySelector(sel);
const api = (path) => fetch(`/api/${path}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status} ${path}`))));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (v, d = 0) => (v == null || Number.isNaN(v) ? '–' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: d, minimumFractionDigits: d }));
const compact = (v) => (v == null ? '–' : Math.abs(v) >= 1000 ? `${fmt(v / 1000, Math.abs(v) >= 10000 ? 0 : 1)} mil` : fmt(v));
const signed = (v) => (v > 0 ? `+${compact(v)}` : v < 0 ? `−${compact(-v)}` : '0');
const titleCase = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/(^|\s|-)\p{L}/gu, (m) => m.toUpperCase())
    .replace(/\s(D[aeo]s?|E)\s/g, (m) => m.toLowerCase());
const time = (d, opts = { hour: '2-digit', minute: '2-digit' }) => new Date(d).toLocaleString('pt-BR', opts);
const dark = () => getComputedStyle(document.documentElement).colorScheme === 'dark';

// ---------------------------------------------------------------- colour scales

// US EPA AQI categories (standard colours; always shown with a label).
const AQI = [
  { max: 50, label: 'Boa', color: '#00a65a', light: false },
  { max: 100, label: 'Moderada', color: '#e5c300', light: true },
  { max: 150, label: 'Ruim para grupos sensíveis', color: '#ff7e00', light: true },
  { max: 200, label: 'Ruim', color: '#e3001b', light: false },
  { max: 300, label: 'Muito ruim', color: '#8f3f97', light: false },
  { max: Infinity, label: 'Perigosa', color: '#7e0023', light: false },
];
const aqiCat = (v) => (v == null ? null : AQI.find((c) => v <= c.max));
const SEVERITY_COLORS = ['#00a65a', '#e5c300', '#ff7e00', '#e3001b', '#8f3f97', '#7e0023'];
const UP = () => (dark() ? '#f0584d' : '#d9342b');
const DOWN = () => (dark() ? '#7b9bf0' : '#4a6fd8');

// Stepped scales: value < steps[0] -> colors[0] (null = plain land), etc.
const METRICS = {
  focos: {
    label: 'Focos de calor nas últimas 24h',
    steps: [1, 6, 21, 51, 151],
    colors: [null, '#f5c4b8', '#ec9483', '#e0614f', '#c93a2e', '#931f1a'],
    dark: [null, '#4d2723', '#7a3329', '#ad4233', '#e0573f', '#ff8f6e'],
    ticks: 'até 5 · 20 · 50 · 150 · mais focos',
    timed: false,
  },
  fumaca: {
    label: 'Fumaça e PM2,5 na superfície',
    unit: 'µg/m³',
    steps: [10, 15, 35, 55, 100],
    colors: [null, '#ddd3dc', '#bba6b8', '#937590', '#6a4a68', '#41283f'],
    dark: [null, '#3a3039', '#574456', '#7a5f78', '#a2829f', '#cdb0ca'],
    ticks: '10 · 15 · 35 · 55 · 100+ µg/m³',
    agg: 'max',
    timed: true,
  },
  iqa: {
    label: 'Qualidade do ar (IQA padrão EUA, CAMS)',
    steps: [51, 101, 151, 201, 301],
    colors: AQI.map((c) => c.color),
    categorical: true,
    timed: true,
  },
  probabilidade: {
    label: 'Previsão de novos focos (probabilidade na célula de 0,5°)',
    steps: [0.05, 0.15, 0.3, 0.5, 0.7],
    colors: [null, '#f8d9b5', '#f2b179', '#e7803f', '#cc4b1f', '#8e2a10'],
    dark: [null, '#4a3322', '#7a4a26', '#b0632a', '#e0803a', '#ffb070'],
    ticks: '5 · 15 · 30 · 50 · 70%+',
    format: (v) => `${fmt(v * 100)}%`,
    timed: true,
  },
  risco: {
    label: 'Risco meteorológico de fogo (0 a 1)',
    steps: [0.2, 0.4, 0.6, 0.8],
    colors: ['#f7efcf', '#f3d58a', '#eda64f', '#d9692e', '#a13a17'],
    dark: ['#3a3527', '#6b5a2c', '#a5762f', '#d9692e', '#ff9a5c'],
    ticks: '0,2 · 0,4 · 0,6 · 0,8',
    format: (v) => fmt(v, 2),
    timed: true,
  },
  pm25: {
    label: 'PM2,5 total (previsão CAMS)',
    unit: 'µg/m³',
    steps: [12, 35.5, 55.5, 150.5],
    colors: ['#ece6f6', '#c3b0e6', '#9372cf', '#6236a8', '#3b0f75'],
    dark: ['#2d2838', '#4b3d6e', '#6e55a8', '#9a7de0', '#c9b5ff'],
    ticks: '12 · 35 · 55 · 150 µg/m³',
    timed: true,
  },
  temp: {
    label: 'Temperatura',
    unit: '°C',
    steps: [15, 20, 25, 30, 35],
    colors: ['#dce8f3', '#f6e3c8', '#f4c38f', '#ee9a5a', '#d8622f', '#9c3216'],
    ticks: '15 · 20 · 25 · 30 · 35 °C',
    format: (v) => `${fmt(v)}°`,
    timed: true,
  },
  umidade: {
    label: 'Umidade relativa do ar',
    unit: '%',
    steps: [30, 45, 60, 75, 90],
    colors: ['#a8582a', '#d9a86a', '#efdcae', '#bcd8e6', '#6ea7cf', '#2f6a9f'],
    ticks: '30 · 45 · 60 · 75 · 90%',
    format: (v) => `${fmt(v)}%`,
    timed: true,
  },
};
// Grid snapshot keys for the CAMS / weather fields.
const NODE_KEY = { iqa: 'aqi', pm25: 'pm25', risco: 'danger', temp: 'temp', umidade: 'rh' };

const palette = (spec) => (dark() && spec.dark ? spec.dark : spec.colors);
function binColor(spec, v) {
  if (v == null || Number.isNaN(v)) return null;
  let k = 0;
  while (k < spec.steps.length && v >= spec.steps[k]) k++;
  return palette(spec)[k];
}
const formatValue = (spec, v) => (v == null ? '–' : spec.format ? spec.format(v) : fmt(v));

const COUNTRY_PT = {
  Brasil: 'Brasil', Bolivia: 'Bolívia', Colombia: 'Colômbia', Ecuador: 'Equador', Guyana: 'Guiana', Paraguay: 'Paraguai', Uruguay: 'Uruguai',
  'French Guiana': 'Guiana Francesa', Peru: 'Peru', Venezuela: 'Venezuela', Argentina: 'Argentina', Chile: 'Chile', Suriname: 'Suriname',
};
const countryPt = (c) => COUNTRY_PT[c] ?? c;
const REGIONS_BR = { 1: 'N', 2: 'NE', 3: 'SE', 4: 'S', 5: 'CO' };

// ---------------------------------------------------------------- state

const state = {
  hour: 0,
  metric: 'focos',
  windLevel: '10m',
  grid: null,
  ignition: null,
  smoke: null,
  clusters: [],
  locations: [],
  areas: null,
  fires24: [],
  bbox: null,
  geo: null,
  munValues: new Map(),
  stateValues: new Map(),
};

// ---------------------------------------------------------------- map

const map = L.map('map', { zoomControl: false, zoomAnimation: false, zoomSnap: 0.25, zoomDelta: 0.5, minZoom: 2.5, maxZoom: 12 }).setView([-14, -54], 4);
L.control.zoom({ position: 'bottomright', zoomInTitle: 'Aproximar', zoomOutTitle: 'Afastar' }).addTo(map);
map.attributionControl.setPrefix('').addAttribution('INPE · IBGE · Natural Earth · Open-Meteo · CAMS');

const fireRenderer = L.canvas({ padding: 0.3 });
const layers = {
  fires: L.featureGroup(),
  spread: L.layerGroup(),
  wind: new FlowLayer(),
  cities: L.layerGroup(),
};
// Fire points and spread ellipses only make sense once the map is zoomed in.
const ZOOMED = { fires: 6, spread: 6, cities: 5 };
function syncLayers() {
  for (const [name, layer] of Object.entries(layers)) {
    const on = document.querySelector(`[data-layer="${name}"]`).checked && map.getZoom() >= (ZOOMED[name] ?? 0);
    if (on && !map.hasLayer(layer)) layer.addTo(map);
    if (!on && map.hasLayer(layer)) layer.remove();
  }
}
map.on('zoomend', syncLayers);

let vector = null;

/** Bilinear sampler over a regular set of cell centres. */
function cellSampler(cells, step, bbox, valueIdx = 2, fill = 0) {
  const rows = Math.ceil((bbox.north - bbox.south) / step);
  const cols = Math.ceil((bbox.east - bbox.west) / step);
  const arr = new Float32Array(rows * cols).fill(fill);
  for (const c of cells) {
    const r = Math.floor((c[0] - bbox.south) / step);
    const k = Math.floor((c[1] - bbox.west) / step);
    if (r >= 0 && r < rows && k >= 0 && k < cols) arr[r * cols + k] = c[valueIdx];
  }
  return (lat, lon) => {
    const fr = Math.min(Math.max((lat - bbox.south) / step - 0.5, 0), rows - 1);
    const fc = Math.min(Math.max((lon - bbox.west) / step - 0.5, 0), cols - 1);
    const r0 = Math.floor(fr);
    const c0 = Math.floor(fc);
    const r1 = Math.min(r0 + 1, rows - 1);
    const c1 = Math.min(c0 + 1, cols - 1);
    const dr = fr - r0;
    const dc = fc - c0;
    return arr[r0 * cols + c0] * (1 - dr) * (1 - dc) + arr[r0 * cols + c1] * (1 - dr) * dc + arr[r1 * cols + c0] * dr * (1 - dc) + arr[r1 * cols + c1] * dr * dc;
  };
}

function nodeSampler(key) {
  const g = state.grid;
  if (!g) return null;
  const lats = [...new Set(g.nodes.map((n) => n.lat))];
  const lons = [...new Set(g.nodes.map((n) => n.lon))];
  // Flat value table (NaN = missing) so sampling allocates nothing.
  const vals = new Float32Array(lats.length * lons.length).fill(NaN);
  g.nodes.forEach((n, i) => {
    if (n[key] != null) vals[i] = n[key];
  });
  return (lat, lon) => {
    const fi = Math.min(Math.max((lat - lats[0]) / g.step, 0), lats.length - 1);
    const fj = Math.min(Math.max((lon - lons[0]) / g.step, 0), lons.length - 1);
    const i0 = Math.floor(fi);
    const j0 = Math.floor(fj);
    const i1 = Math.min(i0 + 1, lats.length - 1);
    const j1 = Math.min(j0 + 1, lons.length - 1);
    const di = fi - i0;
    const dj = fj - j0;
    let s = 0;
    let w = 0;
    const add = (i, j, ww) => {
      const v = vals[i * lons.length + j];
      if (ww === 0 || Number.isNaN(v)) return;
      s += v * ww;
      w += ww;
    };
    add(i0, j0, (1 - di) * (1 - dj));
    add(i0, j1, (1 - di) * dj);
    add(i1, j0, di * (1 - dj));
    add(i1, j1, di * dj);
    return w ? s / w : null;
  };
}

function fieldSampler(metric) {
  if (metric === 'fumaca') return smokeSampler(state.hour);
  if (metric === 'probabilidade') {
    const day = ignitionDay();
    return day && cellSampler(day.cells, state.ignition.grid.step, state.ignition.grid.bbox);
  }
  return NODE_KEY[metric] ? nodeSampler(NODE_KEY[metric]) : null;
}

/** The two smoke snapshots around an hour and the blend between them. */
function smokeBracket(hour) {
  const snaps = state.smoke?.snapshots ?? [];
  if (!snaps.length) return null;
  let a = snaps[0];
  let b = snaps[0];
  for (const s of snaps) {
    if (s.hours <= hour) a = s;
    if (s.hours >= hour) {
      b = s;
      break;
    }
    b = s;
  }
  const f = b.hours > a.hours ? (hour - a.hours) / (b.hours - a.hours) : 0;
  return { a, b, f: Math.min(1, Math.max(0, f)) };
}

// Each snapshot's cells unpacked into a dense grid once.
const smokeGrids = new WeakMap();
function smokeGrid(snap) {
  if (!smokeGrids.has(snap)) {
    const { step, bbox } = state.smoke.grid;
    const rows = Math.ceil((bbox.north - bbox.south) / step);
    const cols = Math.ceil((bbox.east - bbox.west) / step);
    const arr = new Float32Array(rows * cols);
    for (const c of snap.cells) {
      const r = Math.floor((c[0] - bbox.south) / step);
      const k = Math.floor((c[1] - bbox.west) / step);
      if (r >= 0 && r < rows && k >= 0 && k < cols) arr[r * cols + k] = c[2];
    }
    smokeGrids.set(snap, { arr, rows, cols });
  }
  return smokeGrids.get(snap);
}

/** CAMS PM2.5 (regional haze included) at any fractional hour: bilinear in space, linear in time. */
const camsFrames = new WeakMap();
function camsSampler(hour) {
  const c = state.smoke?.cams;
  if (!c?.frames?.length) return null;
  if (!camsFrames.has(c)) camsFrames.set(c, c.frames.map((f) => Float32Array.from(f, (v) => (v == null ? NaN : v))));
  const frames = camsFrames.get(c);
  const x = Math.min(Math.max(hour / (c.hours[1] - c.hours[0] || 3), 0), frames.length - 1);
  const k0 = Math.floor(x);
  const k1 = Math.min(k0 + 1, frames.length - 1);
  const t = x - k0;
  const nLon = c.lons.length;
  const nLat = c.lats.length;
  return (lat, lon) => {
    const fi = (lat - c.lats[0]) / c.step;
    const fj = (lon - c.lons[0]) / c.step;
    if (fi < 0 || fj < 0 || fi > nLat - 1 || fj > nLon - 1) return 0;
    const i0 = Math.floor(fi);
    const j0 = Math.floor(fj);
    const i1 = Math.min(i0 + 1, nLat - 1);
    const j1 = Math.min(j0 + 1, nLon - 1);
    const di = fi - i0;
    const dj = fj - j0;
    let s = 0;
    let w = 0;
    const add = (i, j, ww) => {
      const k = i * nLon + j;
      const a = frames[k0][k];
      if (ww === 0 || Number.isNaN(a)) return;
      const b = frames[k1][k];
      s += (Number.isNaN(b) ? a : a + (b - a) * t) * ww;
      w += ww;
    };
    add(i0, j0, (1 - di) * (1 - dj));
    add(i0, j1, (1 - di) * dj);
    add(i1, j0, di * (1 - dj));
    add(i1, j1, di * dj);
    // Fade out towards the coast rather than ending in a hard edge.
    return w ? (s / w) * Math.min(1, w * 2) : 0;
  };
}

/**
 * Smoke PM2.5 at any fractional hour: the larger of CAMS (regional haze,
 * coarse) and the plume model (fresh smoke near active fires, fine).
 */
function smokeSampler(hour) {
  const plume = plumeSampler(hour);
  const cams = camsSampler(hour);
  if (!plume || !cams) return plume ?? cams;
  return (lat, lon) => Math.max(plume(lat, lon), cams(lat, lon));
}

/** Plume-model smoke at any fractional hour, blending the two nearest forecast snapshots. */
function plumeSampler(hour) {
  const br = smokeBracket(hour);
  if (!br) return null;
  const { step, bbox } = state.smoke.grid;
  const A = smokeGrid(br.a);
  const B = smokeGrid(br.b);
  const { rows, cols } = A;
  return (lat, lon) => {
    const fr = Math.min(Math.max((lat - bbox.south) / step - 0.5, 0), rows - 1);
    const fc = Math.min(Math.max((lon - bbox.west) / step - 0.5, 0), cols - 1);
    const r0 = Math.floor(fr);
    const c0 = Math.floor(fc);
    const r1 = Math.min(r0 + 1, rows - 1);
    const c1 = Math.min(c0 + 1, cols - 1);
    const dr = fr - r0;
    const dc = fc - c0;
    const at = (g) => g.arr[r0 * cols + c0] * (1 - dr) * (1 - dc) + g.arr[r0 * cols + c1] * (1 - dr) * dc + g.arr[r1 * cols + c0] * dr * (1 - dc) + g.arr[r1 * cols + c1] * dr * dc;
    return br.f ? at(A) * (1 - br.f) + at(B) * br.f : at(A);
  };
}

const SMOKE_FLOOR = 10;

/**
 * Continuous translucent smoke cloud over the whole map, for a fractional hour.
 * Each forecast frame (plume snapshots, CAMS 3-hour steps) is sampled onto the
 * overlay's pixels once and cached; a frame of playback then only blends two
 * cached arrays per source and maps values through a colour lookup table.
 */
const OVERLAY_W = 260;
function smokeOverlay(hour) {
  const sm = state.smoke;
  if (!sm?.snapshots?.length && !sm?.cams) return null;
  const bbox = sm.grid?.bbox ?? state.bbox;
  const W = OVERLAY_W;
  const yN = merc(bbox.north);
  const yS = merc(bbox.south);
  const H = Math.round((W * (yN - yS)) / (((bbox.east - bbox.west) * Math.PI) / 180));
  const N = W * H;
  let cache = smokeOverlay.cache;
  if (cache?.smoke !== sm) {
    // Pixel centres in lat/lon, shared by every frame.
    const lat = new Float32Array(H);
    for (let py = 0; py < H; py++) lat[py] = (Math.atan(Math.sinh(yN - ((py + 0.5) / H) * (yN - yS))) * 180) / Math.PI;
    const lon = new Float32Array(W);
    for (let px = 0; px < W; px++) lon[px] = bbox.west + ((px + 0.5) / W) * (bbox.east - bbox.west);
    cache = smokeOverlay.cache = { smoke: sm, lat, lon, frames: new Map() };
  }
  const field = (key, sampler) => {
    if (!cache.frames.has(key)) {
      const out = new Float32Array(N);
      if (sampler) for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) out[py * W + px] = sampler(cache.lat[py], cache.lon[px]);
      cache.frames.set(key, out);
    }
    return cache.frames.get(key);
  };
  // Plume model: the two snapshots around the hour.
  const br = smokeBracket(hour);
  const pa = br && field(`p${br.a.hours}`, plumeSampler(br.a.hours));
  const pb = br && field(`p${br.b.hours}`, plumeSampler(br.b.hours));
  // CAMS: the two 3-hour frames around the hour.
  const c = sm.cams;
  const cstep = c ? c.hours[1] - c.hours[0] || 3 : 3;
  const cx = c ? Math.min(Math.max(hour / cstep, 0), c.frames.length - 1) : 0;
  const k0 = Math.floor(cx);
  const k1 = Math.min(k0 + 1, (c?.frames.length ?? 1) - 1);
  const ca = c && field(`c${k0}`, camsSampler(k0 * cstep));
  const cb = c && field(`c${k1}`, camsSampler(k1 * cstep));
  const ct = cx - k0;

  // Colour lookup every 0.5 µg/m³ up to 150, interpolated between the scale's breaks.
  const spec = METRICS.fumaca;
  const stops = spec.steps.map((v, i) => [v, [1, 3, 5].map((k) => parseInt(palette(spec)[i + 1].slice(k, k + 2), 16))]);
  const lut = new Uint8ClampedArray(301 * 4);
  for (let i = 0; i <= 300; i++) {
    const v = i / 2;
    if (v <= SMOKE_FLOOR) continue;
    let k = 0;
    while (k < stops.length - 1 && v > stops[k + 1][0]) k++;
    const [v0, c0] = stops[k];
    const [v1, c1] = stops[Math.min(k + 1, stops.length - 1)];
    const t = v1 > v0 ? Math.min(1, Math.max(0, (v - v0) / (v1 - v0))) : 1;
    for (let ch = 0; ch < 3; ch++) lut[i * 4 + ch] = c0[ch] + (c1[ch] - c0[ch]) * t;
    // Below ~10 µg/m³ is clean background air: transparent.
    lut[i * 4 + 3] = 255 * Math.min(0.85, (v - SMOKE_FLOOR) / 30);
  }

  // One canvas and pixel buffer reused across frames, so playback makes no garbage.
  const canvas = (smokeOverlay.canvas ??= document.createElement('canvas'));
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
    smokeOverlay.img = null;
  }
  const ctx = canvas.getContext('2d');
  const img = (smokeOverlay.img ??= ctx.createImageData(W, H));
  const data = img.data;
  const pf = br?.f ?? 0;
  for (let i = 0; i < N; i++) {
    const plume = pa ? pa[i] + (pb[i] - pa[i]) * pf : 0;
    const cams = ca ? ca[i] + (cb[i] - ca[i]) * ct : 0;
    const v = plume > cams ? plume : cams;
    const o = Math.min(300, Math.max(0, Math.round(v * 2))) * 4;
    const d = i * 4;
    data[d] = lut[o];
    data[d + 1] = lut[o + 1];
    data[d + 2] = lut[o + 2];
    data[d + 3] = lut[o + 3];
  }
  ctx.putImageData(img, 0, 0);
  return { canvas, bbox };
}

function ignitionDay() {
  const days = state.ignition?.days ?? [];
  const offset = Math.floor((new Date().getUTCHours() + state.hour) / 24);
  return days.find((d) => d.offset === offset) ?? days[0];
}

const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

/** Field (or fire density) raster over the data domain, in Web-Mercator rows, for the countries outside Brazil. */
function buildRaster(spec, sampler) {
  if (!state.bbox) return null;
  const { south, north, west, east } = state.bbox;
  const canvas = document.createElement('canvas');
  if (state.metric === 'focos') {
    // Unique fires counted on a 0.5° grid, so the rest of the continent reads like the municipalities.
    const step = 0.5;
    const cols = Math.round((east - west) / step);
    const counts = new Map();
    for (const f of state.fires24) {
      if (f.country === 'Brasil') continue;
      const k = `${Math.floor((f.lat - south) / step)},${Math.floor((f.lon - west) / step)}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const W = cols;
    const H = 640;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    const yN = merc(north);
    const yS = merc(south);
    for (const [k, n] of counts) {
      const [r, c] = k.split(',').map(Number);
      const color = binColor(spec, n);
      if (!color) continue;
      const top = ((yN - merc(south + (r + 1) * step)) / (yN - yS)) * H;
      const bot = ((yN - merc(south + r * step)) / (yN - yS)) * H;
      ctx.fillStyle = color;
      ctx.fillRect(c, top, 1, Math.max(1, bot - top));
    }
    return { canvas, bbox: state.bbox };
  }
  if (!sampler) return null;
  // The source grids are 0.5° or coarser, so 0.25° pixels lose nothing.
  const W = Math.min(480, Math.round((east - west) / 0.25));
  const H = Math.min(480, Math.round((north - south) / 0.25));
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(W, H);
  const yN = merc(north);
  const yS = merc(south);
  const rgb = new Map();
  for (let py = 0; py < H; py++) {
    const y = yN - ((py + 0.5) / H) * (yN - yS);
    const lat = (Math.atan(Math.sinh(y)) * 180) / Math.PI;
    for (let px = 0; px < W; px++) {
      const color = binColor(spec, sampler(lat, west + ((px + 0.5) / W) * (east - west)));
      if (!color) continue;
      if (!rgb.has(color)) rgb.set(color, [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)));
      const [r, g, b] = rgb.get(color);
      const o = (py * W + px) * 4;
      img.data[o] = r;
      img.data[o + 1] = g;
      img.data[o + 2] = b;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return { canvas, bbox: state.bbox };
}

/** Recomputes municipality values for the current metric/hour and hands the view to the vector map. */
function updateView() {
  if (!vector) return;
  const spec = METRICS[state.metric];
  const sampler = spec.timed ? fieldSampler(state.metric) : null;
  const areas = state.areas;
  const values = new Map();
  for (const m of state.geo.municipalities) {
    const v = state.metric === 'focos' ? (areas?.municipalities[m.id]?.[0] ?? 0) : sampler ? sampler(m.label[0], m.label[1]) : null;
    values.set(m.id, v);
  }
  // State aggregates: sum of fires, max of smoke, mean of the rest.
  const agg = new Map();
  for (const m of state.geo.municipalities) {
    const v = values.get(m.id);
    if (v == null) continue;
    const code = Math.floor(m.id / 100000);
    const a = agg.get(code) ?? { sum: 0, n: 0, max: -Infinity };
    a.sum += v;
    a.n++;
    a.max = Math.max(a.max, v);
    agg.set(code, a);
  }
  state.munValues = values;
  state.stateValues = new Map([...agg].map(([k, a]) => [k, state.metric === 'focos' ? (areas?.states[k]?.[0] ?? 0) : spec.agg === 'max' ? a.max : a.sum / a.n]));
  const colors = new Map([...values].map(([id, v]) => [id, binColor(spec, v)]));
  const othersTotal = Object.entries(areas?.countries ?? {}).reduce((s, [k, e]) => (k === 'Brasil' ? s : s + e[0]), 0);

  const smoke = state.metric === 'fumaca';
  vector.setOverlay(smoke ? smokeOverlay(state.hour) : null);
  vector.setView({
    // Smoke is drawn as one continuous cloud, so municipalities stay plain land under it.
    munColor: smoke ? () => null : (m) => colors.get(m.id),
    raster: smoke ? null : buildRaster(spec, sampler),
    stateLabel: (s) => {
      const v = state.stateValues.get(s.code);
      if (state.metric === 'focos') {
        const [n, prev] = areas?.states[s.code] ?? [0, 0];
        return { value: compact(n), dot: n > prev ? UP() : n < prev ? DOWN() : null };
      }
      return v == null ? null : { value: formatValue(spec, v), dot: binColor(spec, v) };
    },
    countryLabel: (c) => (state.metric === 'focos' && areas?.countries[c.key] ? `${compact(areas.countries[c.key][0])} focos` : null),
    globe: state.metric === 'focos' ? { value: compact(othersTotal), dot: null } : null,
  });
  renderLegend();
  $('#timebar').classList.toggle('idle', !spec.timed);
}

function renderLegend() {
  const spec = METRICS[state.metric];
  const el = $('#legend');
  if (spec.categorical) {
    el.innerHTML = `<div class="title">${spec.label}</div><div class="cats">${AQI.map((c) => `<span class="pill" style="--c:${c.color}">${c.label}${c.max < Infinity ? ` (até ${c.max})` : ''}</span>`).join('')}</div>`;
    return;
  }
  const swatches = palette(spec)
    .filter(Boolean)
    .map((c) => `<i style="--c:${c}"></i>`)
    .join('');
  let extra = '';
  if (state.metric === 'focos' && state.areas) {
    let up = 0;
    let down = 0;
    let any = 0;
    for (const [n, prev] of Object.values(state.areas.municipalities)) {
      if (n) any++;
      if (n > prev) up++;
      else if (n < prev) down++;
    }
    extra = `<div class="row"><span class="sq" style="--c:${UP()}"></span><b>${fmt(up)}</b> municípios com mais focos que nas 24h anteriores</div>
      <div class="row"><span class="sq" style="--c:${DOWN()}"></span><b>${fmt(down)}</b> com menos</div>
      <div class="row note" style="margin:0">${fmt(any)} municípios com focos · cor dos estados = tendência</div>`;
  } else if (state.metric === 'fumaca') {
    extra = state.smoke?.snapshots?.length ? '<div class="note">Maior valor entre a previsão CAMS (névoa regional, inclui poluição urbana) e o modelo de plumas dos focos ativos · linhas animadas = vento</div>' : '';
  } else if (state.metric === 'probabilidade') {
    const d = ignitionDay();
    extra = d ? `<div class="note">Para ${new Date(`${d.date}T12:00Z`).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'short' })} · só perto de focos recentes</div>` : '';
  }
  el.innerHTML = `<div class="title">${spec.label}</div><div class="steps">${swatches}<span>${spec.ticks}</span></div>${extra}`;
}

// ---------------------------------------------------------------- hover card

const tip = $('#tooltip');
function placeTip(evt) {
  const x = Math.min(evt.clientX + 16, innerWidth - tip.offsetWidth - 8);
  const y = Math.min(evt.clientY + 16, innerHeight - tip.offsetHeight - 8);
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}
function showTip(evt, html) {
  tip.innerHTML = html;
  tip.hidden = false;
  placeTip(evt);
}
const hideTip = () => (tip.hidden = true);

function hoverCard(hit, evt) {
  if (!hit || !evt) return hideTip();
  const spec = METRICS[state.metric];
  const areas = state.areas;
  if (hit.kind === 'municipality') {
    const m = hit.f;
    const st = state.geo.states.find((s) => s.code === Math.floor(m.id / 100000));
    const [n, prev, frp] = areas?.municipalities[m.id] ?? [0, 0, 0];
    const v = state.munValues.get(m.id);
    const delta = n - prev;
    const main =
      state.metric === 'focos'
        ? `<div class="big">${fmt(n)} <span class="sm">${n === 1 ? 'foco' : 'focos'} em 24h</span></div>`
        : `<div class="big">${spec.categorical ? fmt(v) : formatValue(spec, v)} <span class="sm">${esc(spec.unit ?? '')}</span></div><div class="sm">${esc(spec.categorical ? (aqiCat(v)?.label ?? '') : spec.label)}</div>`;
    showTip(
      evt,
      `<div class="hd"><span class="uf">${esc(st?.uf ?? '')}</span><div><div class="nm">${esc(m.name)}</div><div class="sm">${esc(st?.name ?? '')}</div></div></div>
      ${main}
      <div class="rows">
        ${state.metric === 'focos' ? '' : `<span>Focos em 24h</span><span>${fmt(n)}</span>`}
        <span>24h anteriores</span><span>${fmt(prev)}</span>
        <span>Variação</span><span class="${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}">${signed(delta)}</span>
        <span>Potência radiativa</span><span>${fmt(frp)} MW</span>
      </div>`,
    );
  } else {
    const c = hit.f;
    const [n, prev] = areas?.countries[c.key] ?? [null, null];
    const ll = map.mouseEventToLatLng(evt);
    const v = spec.timed ? fieldSampler(state.metric)?.(ll.lat, ll.lng) : null;
    showTip(
      evt,
      `<div class="hd"><div><div class="nm">${esc(c.name)}</div></div></div>
      ${v != null ? `<div class="big">${spec.categorical ? fmt(v) : formatValue(spec, v)} <span class="sm">${esc(spec.unit ?? '')}</span></div><div class="sm">${esc(spec.categorical ? (aqiCat(v)?.label ?? '') : spec.label)} neste ponto</div>` : ''}
      <div class="rows">
        <span>Focos em 24h</span><span>${n == null ? 'sem cobertura' : fmt(n)}</span>
        ${n == null ? '' : `<span>24h anteriores</span><span>${fmt(prev)}</span>`}
      </div>`,
    );
  }
}

// ---------------------------------------------------------------- fires & spread

const ageColor = (h) => (h <= 3 ? '#fde047' : h <= 12 ? '#fb923c' : h <= 24 ? '#dc2626' : '#7f1d1d');
const firesUrl = (hours, filter) => `fires?hours=${hours}&filter=${encodeURIComponent(filter)}`;
const rowsOf = (data) => {
  const col = Object.fromEntries(data.columns.map((c, i) => [c, i]));
  return data.rows.map((r) => Object.fromEntries(Object.entries(col).map(([k, i]) => [k, r[i]])));
};

async function loadFires() {
  const hours = $('#fire-hours').value;
  const filter = $('#fire-filter').value;
  const rows = hours === '24' && !filter ? state.fires24 : rowsOf(await api(firesUrl(hours, filter)));
  layers.fires.clearLayers();
  for (const r of rows) {
    const frp = r.frp ?? 5;
    L.circleMarker([r.lat, r.lon], {
      renderer: fireRenderer,
      radius: Math.min(9, 2.5 + Math.sqrt(frp) / 3),
      color: '#450a0a',
      weight: 0.6,
      fillColor: ageColor(r.ageHours),
      fillOpacity: 0.95,
      row: r,
    }).addTo(layers.fires);
  }
}

// One popup for the whole layer, built on click instead of one HTML string per fire.
layers.fires.bindPopup(({ options: { row: r } }) =>
  `<b>${r.municipality ? `${esc(titleCase(r.municipality))} – ${esc(titleCase(r.state))}` : 'Foco ativo'}</b><br>
   ${esc(countryPt(r.country) ?? '')}${r.biome ? ` · ${esc(r.biome)}` : ''} · ${esc(r.satellite)}<br>
   Detectado há ${fmt(r.ageHours, 1)} h<br>
   Potência radiativa (FRP): ${fmt(r.frp, 1)} MW · Dias sem chuva: ${fmt(r.daysNoRain)}<br>
   Risco de fogo (INPE): ${r.fireRisk == null ? '–' : fmt(r.fireRisk * 100) + '%'}`,
);

function drawSpread() {
  layers.spread.clearLayers();
  // The API sends only the largest fronts, to keep the map readable.
  const top = state.clusters.filter((c) => c.horizons.length);
  for (const c of top) {
    [...c.horizons].reverse().forEach((h, k) => {
      L.polygon(h.polygon, { color: '#b91c1c', weight: 1, dashArray: k === 0 ? '4 3' : null, fillColor: '#ef4444', fillOpacity: 0.08 + 0.06 * k })
        .bindPopup(clusterPopup(c))
        .addTo(layers.spread);
    });
  }
}

const compass = (deg) => ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO'][Math.round(((deg % 360) + 360) % 360 / 45) % 8];

function clusterPopup(c) {
  const rows = c.horizons
    .map((h) => `<tr><td>+${h.hours}h</td><td>${fmt(h.headKm, 1)} km</td><td>${fmt(h.windKmh)} km/h de ${compass(h.windFrom)}</td><td>${fmt(h.danger, 2)}</td></tr>`)
    .join('');
  const where = c.municipality ? `${esc(titleCase(c.municipality))}/${esc(titleCase(c.state))}` : esc(countryPt(c.country) ?? '');
  return `<b>Frente de fogo – ${where}</b><br>
    ${c.detections} detecções · ${fmt(c.frp)} MW${c.biome ? ` · ${esc(c.biome)}` : ''}<br>
    Última detecção: ${time(c.lastSeen, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}<br>
    <table style="margin-top:6px;font-size:12px"><tr><th>Horizonte</th><th>Avanço da frente</th><th>Vento</th><th>Risco</th></tr>${rows}</table>
    <small>Elipses: área que a frente pode atingir (modelo heurístico).</small>`;
}

// ---------------------------------------------------------------- wind

function drawWind() {
  layers.wind.setField(state.grid, state.windLevel);
}

// ---------------------------------------------------------------- cities

function drawCities() {
  layers.cities.clearLayers();
  for (const loc of state.locations) {
    const c = aqiCat(loc.aqi);
    L.marker([loc.lat, loc.lon], {
      icon: L.divIcon({ className: '', html: `<div class="city-dot ${loc.watchpoint ? 'watch' : ''}" style="width:12px;height:12px;background:${c?.color ?? '#8a8680'}"></div>`, iconSize: [12, 12], iconAnchor: [6, 6] }),
      title: `${loc.name}: IQA ${fmt(loc.aqi)}${c ? ` (${c.label})` : ''}`,
      zIndexOffset: 1000,
    })
      .on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        showLocation(loc.id);
      })
      .addTo(layers.cities);
  }
}

// ---------------------------------------------------------------- charts (inline SVG)

/** Single-series column chart with hover tooltips. data: [{label, value, tip}] */
function barChart(el, data, { height = 120 } = {}) {
  const W = 300;
  const pad = { l: 34, r: 4, t: 8, b: 18 };
  const max = Math.max(1, ...data.map((d) => d.value));
  const nice = niceMax(max);
  const bw = (W - pad.l - pad.r) / data.length;
  const y = (v) => pad.t + (height - pad.t - pad.b) * (1 - v / nice);
  const ticks = [0, nice / 2, nice];
  el.innerHTML = `<svg viewBox="0 0 ${W} ${height}" role="img">
    ${ticks.map((t) => `<line class="gridline" x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}"/><g class="axis"><text x="${pad.l - 4}" y="${y(t) + 3}" text-anchor="end">${compact(t)}</text></g>`).join('')}
    ${data
      .map((d, i) => {
        const x = pad.l + i * bw + 2;
        const h = Math.max(0, y(0) - y(d.value));
        const w = bw - 4;
        const r = Math.min(4, w / 2, h);
        // Rounded data end, square at the baseline.
        const path = h > 0 ? `M${x},${y(0)} V${y(d.value) + r} Q${x},${y(d.value)} ${x + r},${y(d.value)} H${x + w - r} Q${x + w},${y(d.value)} ${x + w},${y(d.value) + r} V${y(0)} Z` : '';
        return `<path d="${path}" fill="var(--bar)" opacity="${d.partial ? 0.45 : 1}"/>
          <g class="axis"><text x="${x + w / 2}" y="${height - 4}" text-anchor="middle">${esc(d.label)}</text></g>
          <rect class="hit" data-i="${i}" x="${pad.l + i * bw}" y="${pad.t}" width="${bw}" height="${height - pad.t - pad.b}"/>`;
      })
      .join('')}
  </svg>`;
  el.querySelectorAll('.hit').forEach((r) => {
    r.addEventListener('mousemove', (e) => showTip(e, data[r.dataset.i].tip));
    r.addEventListener('mouseleave', hideTip);
  });
}

/** Single-series line chart with crosshair tooltip. data: [{t: Date, v}] */
function lineChart(el, data, { height = 110, unit = '', ref = null, refLabel = '', color = 'var(--accent)', minMax = 50 } = {}) {
  const pts = data.filter((d) => d.v != null);
  if (pts.length < 2) {
    el.innerHTML = '<p class="note">Sem dados.</p>';
    return;
  }
  const W = 320;
  const pad = { l: 30, r: 6, t: 8, b: 18 };
  const t0 = +pts[0].t;
  const t1 = +pts.at(-1).t;
  const nice = niceMax(Math.max(minMax, ref ?? 0, ...pts.map((p) => p.v)));
  const x = (t) => pad.l + ((+t - t0) / (t1 - t0 || 1)) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (height - pad.t - pad.b) * (1 - v / nice);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const xticks = [0, 0.5, 1].map((f) => new Date(t0 + f * (t1 - t0)));
  el.innerHTML = `<svg viewBox="0 0 ${W} ${height}" role="img">
    ${[0, nice / 2, nice].map((t) => `<line class="gridline" x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}"/><g class="axis"><text x="${pad.l - 4}" y="${y(t) + 3}" text-anchor="end">${compact(t)}</text></g>`).join('')}
    ${ref != null ? `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(ref)}" y2="${y(ref)}" stroke="var(--ink-3)" stroke-dasharray="3 3"/><g class="axis"><text x="${W - pad.r}" y="${y(ref) - 3}" text-anchor="end">${esc(refLabel)}</text></g>` : ''}
    ${xticks.map((t, i) => `<g class="axis"><text x="${x(t)}" y="${height - 4}" text-anchor="${['start', 'middle', 'end'][i]}">${time(t, { weekday: 'short', hour: '2-digit' })}</text></g>`).join('')}
    <path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <line class="xh" y1="${pad.t}" y2="${height - pad.b}" stroke="var(--ink-3)" visibility="hidden"/>
    <circle class="dot" r="4" fill="${color}" stroke="var(--surface)" stroke-width="2" visibility="hidden"/>
    <rect class="hit" x="${pad.l}" y="0" width="${W - pad.l - pad.r}" height="${height}"/>
  </svg>`;
  const svg = el.querySelector('svg');
  const xh = svg.querySelector('.xh');
  const dot = svg.querySelector('.dot');
  svg.querySelector('.hit').addEventListener('mousemove', (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const p = pts.reduce((b, q) => (Math.abs(x(q.t) - px) < Math.abs(x(b.t) - px) ? q : b));
    xh.setAttribute('x1', x(p.t));
    xh.setAttribute('x2', x(p.t));
    dot.setAttribute('cx', x(p.t));
    dot.setAttribute('cy', y(p.v));
    xh.setAttribute('visibility', 'visible');
    dot.setAttribute('visibility', 'visible');
    showTip(e, `${time(p.t, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}<br><b>${fmt(p.v, unit ? 1 : 0)} ${unit}</b>${p.extra ?? ''}`);
  });
  svg.querySelector('.hit').addEventListener('mouseleave', () => {
    hideTip();
    xh.setAttribute('visibility', 'hidden');
    dot.setAttribute('visibility', 'hidden');
  });
}

function niceMax(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((n) => n >= v);
}

// ---------------------------------------------------------------- detail panel

function openDetail(html) {
  $('#detail-body').innerHTML = html;
  $('#detail').hidden = false;
}
$('#detail-close').addEventListener('click', () => ($('#detail').hidden = true));

function aqiChip(v) {
  const c = aqiCat(v);
  return `<span class="aqi-chip ${c?.light ? 'light' : ''}" style="--c:${c?.color ?? '#8a8680'}" title="${esc(c?.label ?? 'sem dados')}">${v == null ? '–' : Math.round(v)}</span>`;
}

function showLocation(id) {
  const loc = state.locations.find((l) => l.id === id);
  if (!loc) return;
  map.setView([loc.lat, loc.lon], Math.max(map.getZoom(), 7));
  const now = Date.now();
  openDetail(`
    <p class="title">${esc(loc.name)}${loc.state ? ` – ${esc(loc.state)}` : ''}${loc.country && loc.country !== 'Brasil' ? `, ${esc(loc.country)}` : ''}</p>
    <div>${aqiChip(loc.aqi)} <span class="note">${esc(loc.level?.label ?? 'Sem dados')}</span></div>
    <dl class="kv" style="margin-top:8px">
      <dt>PM2,5</dt><dd>${fmt(loc.pm25, 1)} µg/m³</dd>
      <dt>CO</dt><dd>${fmt(loc.co)} µg/m³</dd>
      <dt>Temperatura</dt><dd>${fmt(loc.temp, 1)} °C</dd>
      <dt>Umidade</dt><dd>${fmt(loc.rh)}%</dd>
      <dt>Frentes de fogo a até 100 km</dt><dd>${loc.nearbyFires}</dd>
      ${loc.watchpoint ? `<dt>Limite de alerta</dt><dd>IQA ${loc.threshold}</dd>` : ''}
    </dl>
    <h3>Previsão do IQA, próximas 48h (CAMS)</h3>
    <div class="chart" id="c-aqi"></div>
    <h3>Fumaça das queimadas (PM2,5), próximas 48h (modelo)</h3>
    <div class="chart" id="c-smoke"></div>
    <h3>IQA, histórico recente</h3>
    <div class="chart" id="c-hist"></div>
    ${loc.watchpoint ? `<button class="btn" id="wp-del" type="button" style="margin-top:10px">Remover ponto monitorado</button>` : ''}
  `);
  lineChart($('#c-aqi'), loc.forecast.map((f) => ({ t: new Date(f.t), v: f.aqi, extra: ` · PM2,5 ${fmt(f.pm25, 1)} µg/m³` })), { ref: 100, refLabel: 'IQA 100' });
  lineChart($('#c-smoke'), loc.smoke.map((v, h) => ({ t: new Date(now + h * 3600000), v })), { unit: 'µg/m³', ref: 25, refLabel: 'alerta 25 µg/m³', minMax: 30, color: '#6b5560' });
  lineChart($('#c-hist'), loc.history.map((r) => ({ t: new Date(r.time), v: r.aqi })), { ref: 100, refLabel: 'IQA 100' });
  $('#wp-del')?.addEventListener('click', async () => {
    await fetch(`/api/watchpoints/${loc.id.replace('wp-', '')}`, { method: 'DELETE' });
    $('#detail').hidden = true;
    refreshLocations();
  });
}

async function showPoint(lat, lon) {
  openDetail('<p class="note">Carregando…</p>');
  const p = await api(`point?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
  const w = p.weather;
  const hit = vector?.hover?.kind === 'municipality' ? vector.hover.f : null;
  openDetail(`
    <p class="title">${hit ? esc(hit.name) : `${fmt(lat, 3)}, ${fmt(lon, 3)}`}</p>
    ${hit ? `<p class="note" style="margin-top:-4px">${fmt(lat, 3)}, ${fmt(lon, 3)}</p>` : ''}
    ${p.inArea ? '' : '<p class="note">Fora da área monitorada: valores extrapolados da borda mais próxima da grade.</p>'}
    <div>${aqiChip(p.air.aqi)} <span class="note">${esc(p.air.level?.label ?? 'Sem dados')} (CAMS, interpolado)</span></div>
    <dl class="kv" style="margin-top:8px">
      <dt>PM2,5</dt><dd>${fmt(p.air.pm25, 1)} µg/m³</dd>
      <dt>Profundidade óptica de aerossol</dt><dd>${fmt(p.air.aod, 2)}</dd>
      <dt>Temperatura</dt><dd>${fmt(w.temp, 1)} °C</dd>
      <dt>Umidade</dt><dd>${fmt(w.rh)}%</dd>
      <dt>Vento</dt><dd>${w.wind ? `${fmt(w.wind.speed)} km/h de ${compass(w.wind.from)}` : '–'}</dd>
      <dt>Índice de Angström</dt><dd>${fmt(w.angstrom, 2)} ${w.angstrom != null && w.angstrom < 2.5 ? '(favorável ao fogo)' : ''}</dd>
    </dl>
    <h3>Probabilidade de fogo nesta célula de 0,5°</h3>
    <dl class="kv">${p.ignition.map((d) => `<dt>${new Date(`${d.date}T12:00Z`).toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric', month: 'short' })}</dt><dd><b>${fmt(d.probability * 100)}%</b> · risco meteorológico ${fmt(d.danger, 2)}</dd>`).join('')}</dl>
    <h3>Fumaça das queimadas (PM2,5, modelo)</h3>
    <div class="chart" id="c-psmoke"></div>
    <h3>Previsão do IQA (CAMS)</h3>
    <div class="chart" id="c-paqi"></div>
    <h3>Focos ativos mais próximos</h3>
    <dl class="kv">${p.nearestFires.map((c) => `<dt>${fmt(c.distanceKm)} km</dt><dd>${esc(c.municipality ? titleCase(c.municipality) : countryPt(c.country))} · ${fmt(c.frp)} MW · ${c.detections} det.</dd>`).join('') || '<dd>Nenhum</dd>'}</dl>
    <form class="watch-form" id="watch-form">
      <input name="name" placeholder="Dê um nome a este lugar" required maxlength="80" aria-label="Nome do ponto monitorado" value="${hit ? esc(hit.name) : ''}" />
      <input name="threshold" type="number" min="1" max="500" value="101" style="max-width:64px" aria-label="Limite de IQA" title="Alertar quando o IQA chegar a" />
      <button class="btn primary" type="submit">Monitorar</button>
    </form>
    <p class="note">Receba alertas deste lugar quando o IQA chegar ao limite, houver previsão de fumaça ou o fogo se aproximar.</p>
  `);
  const now = Date.now();
  lineChart($('#c-psmoke'), p.smoke.map((s) => ({ t: new Date(now + s.hours * 3600000), v: s.pm25 })), { unit: 'µg/m³', ref: 25, refLabel: 'alerta 25 µg/m³', minMax: 30, color: '#6b5560' });
  lineChart($('#c-paqi'), p.aqiForecast.map((f) => ({ t: new Date(f.t), v: f.aqi })), { ref: 100, refLabel: 'IQA 100' });
  $('#watch-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const res = await fetch('/api/watchpoints', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: fd.get('name'), lat, lon, threshold: Number(fd.get('threshold')) }),
    });
    if (res.ok) {
      toast({ severity: 1, title: 'Ponto monitorado adicionado', message: `${fd.get('name')} será avaliado em alguns segundos.` });
      setTimeout(refreshLocations, 4000);
    }
  });
}

map.on('click', (e) => showPoint(e.latlng.lat, e.latlng.lng));

// ---------------------------------------------------------------- scoreboard & sidebars

const statesByCount = () => {
  const byCode = new Map(state.geo.states.map((g) => [g.code, g]));
  return Object.entries(state.areas.states)
    .map(([code, [n, prev]]) => ({ s: byCode.get(Number(code)), n, prev }))
    .filter((x) => x.s)
    .sort((x, y) => y.n - x.n);
};
// Portuguese contractions with each state's article ("pelo Pará", "na Bahia", "em Goiás").
const GENDER = { AC: 'm', AP: 'm', AM: 'm', CE: 'm', DF: 'm', ES: 'm', MA: 'm', PA: 'm', PR: 'm', PI: 'm', RJ: 'm', RN: 'm', RS: 'm', TO: 'm', BA: 'f', PB: 'f' };
const por = (s) => ({ m: 'pelo', f: 'pela' })[GENDER[s.uf]] ?? 'por';
const em = (s) => ({ m: 'no', f: 'na' })[GENDER[s.uf]] ?? 'em';
const arrow = (d) => (d > 0 ? '▲' : d < 0 ? '▼' : '');
const pctChange = (now, before) => (before ? (100 * (now - before)) / before : null);
const deltaText = (pct) => `<b class="${pct > 0 ? 'up' : pct < 0 ? 'down' : ''}">${arrow(pct)} ${fmt(Math.abs(pct))}%</b>`;

/** Header, left and centre: today's fire situation against yesterday and the past week. */
function renderScoreboard() {
  const a = state.areas;
  if (!a || !state.geo) return;
  const daily = a.brazilDaily?.length ? a.brazilDaily : [a.countries.Brasil?.[0] ?? 0];
  const n = daily[0];
  const prev = a.countries.Brasil?.[1] ?? daily[1] ?? 0;
  const week = daily.slice(1);
  const avg = week.length ? week.reduce((x, y) => x + y, 0) / week.length : null;
  const vsYesterday = pctChange(n, prev);
  const vsWeek = avg ? pctChange(n, avg) : null;
  $('#sb-fires').textContent = fmt(n);
  $('#sb-fire-deltas').innerHTML = [
    vsYesterday == null ? null : `${deltaText(vsYesterday)} vs. 24h anteriores`,
    vsWeek == null ? null : `${deltaText(vsWeek)} vs. média de ${week.length} dias`,
  ]
    .filter(Boolean)
    .join(' · ');
  const max = Math.max(1, ...daily);
  $('#sb-spark').innerHTML = [...daily]
    .reverse()
    .map((v, i, arr) => {
      const ago = arr.length - 1 - i;
      return `<i class="${ago ? '' : 'now'}" style="height:${Math.max(6, (100 * v) / max)}%" title="${ago ? `${ago === 1 ? '24 a 48h atrás' : `há ${ago} dias`}` : 'últimas 24h'}: ${fmt(v)} focos"></i>`;
    })
    .join('');

  // Headline: direction of the change, the state with most fires and the states driving the change.
  const top = statesByCount();
  const lead = top[0];
  const leadShare = n && lead ? fmt((100 * lead.n) / n) : '0';
  const risers = top.filter((x) => x.n > x.prev).sort((x, y) => y.n - y.prev - (x.n - x.prev)).slice(0, 2);
  const fallers = top.filter((x) => x.n < x.prev).sort((x, y) => x.n - x.prev - (y.n - y.prev)).slice(0, 2);
  const list = (xs, prep) => xs.map((x) => `${prep(x.s)} ${esc(x.s.name)}`).join(' e ');
  const tail = (text) => `<span class="hl-tail">${text}</span>`;
  let headline;
  if (!lead) headline = 'Focos de calor no Brasil nas últimas 24 horas';
  else if (vsYesterday != null && vsYesterday >= 5 && risers.length) {
    const main = `Focos <em>sobem ${fmt(vsYesterday)}%</em> no Brasil`;
    headline =
      risers[0] === lead
        ? `${main}, puxados ${list([lead], por)}, ${tail(`que concentra ${leadShare}%`)}`
        : `${main}. ${tail(`${esc(lead.s.name)} lidera com ${leadShare}%; alta puxada ${list(risers, por)}`)}`;
  } else if (vsYesterday != null && vsYesterday <= -5 && fallers.length) {
    const main = `Focos <em class="cool">caem ${fmt(-vsYesterday)}%</em> no Brasil`;
    headline =
      fallers[0] === lead
        ? `${main}, com a maior queda ${list([lead], em)}, ${tail(`que ainda concentra ${leadShare}%`)}`
        : `${main}. ${tail(`${esc(lead.s.name)} lidera com ${leadShare}%; queda maior ${list(fallers, em)}`)}`;
  } else {
    const second = top[1];
    headline = `Focos <em>estáveis</em> no Brasil. ${tail(`${esc(lead.s.name)} lidera com ${leadShare}%${second ? `, seguido ${list([second], por)}` : ''}`)}`;
  }
  $('#headline').innerHTML = headline;
  const fronts = state.stats?.last24h?.clusters;
  const biggest = state.clusters.find((c) => c.country === 'Brasil' && c.municipality);
  $('#sb-dek').innerHTML = [
    fronts != null ? `<b>${fmt(fronts)}</b> frentes de fogo ativas na área monitorada` : null,
    biggest ? `a mais intensa em <b>${esc(titleCase(biggest.municipality))}</b> (${esc(titleCase(biggest.state))}), ${fmt(biggest.frp)} MW` : null,
    a.updated ? `atualizado às ${time(a.updated)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

const brazilCities = () => state.locations.filter((l) => l.country === 'Brasil');
const SMOKE_ALERT = 25; // µg/m³, same as the smoke-plume alert

/** Header, right: people exposed, as monitored Brazilian cities with unhealthy air now or smoke on the way. */
function renderAirBand() {
  const cities = brazilCities();
  if (!cities.length) return;
  const bad = cities.filter((l) => l.aqi > 100);
  const smoky = cities.filter((l) => Math.max(0, ...l.smoke) >= SMOKE_ALERT);
  $('#sb-air').textContent = fmt(bad.length);
  $('#sb-air-unit').textContent = bad.length === 1 ? 'cidade com ar insalubre' : 'cidades com ar insalubre';
  $('#sb-air-sub').innerHTML = `<b>${fmt(smoky.length)}</b> com fumaça prevista em 48h · ${fmt(cities.length)} monitoradas`;
  const worst = [...cities].sort((x, y) => (y.aqi ?? -1) - (x.aqi ?? -1))[0];
  $('#sb-worst').innerHTML = worst?.aqi != null ? `Pior agora: ${aqiChip(worst.aqi)} <button type="button" data-id="${esc(worst.id)}">${esc(worst.name)}/${esc(worst.state)}</button>` : '';
  $('#sb-worst button')?.addEventListener('click', (e) => showLocation(e.target.dataset.id));
}

/** Each state's share of Brazil's fires, as one stacked bar plus a ranking. */
function renderStateShare() {
  const top = statesByCount();
  const total = top.reduce((t, x) => t + x.n, 0);
  if (!total) return;
  const shades = palette(METRICS.focos).slice(1).reverse(); // darkest first
  const lead = top.slice(0, shades.length);
  const rest = total - lead.reduce((t, x) => t + x.n, 0);
  const seg = (c, n, label, title) => `<i style="--c:${c};flex-grow:${n}" title="${esc(title)}: ${fmt((100 * n) / total, 1)}%">${(100 * n) / total >= 9 ? `<span>${esc(label)} ${fmt((100 * n) / total)}%</span>` : ''}</i>`;
  $('#state-share').innerHTML = lead.map((x, i) => seg(shades[i], x.n, x.s.uf, x.s.name)).join('') + (rest ? seg('var(--land)', rest, 'Outros', 'Outros estados') : '');
  $('#state-rank').innerHTML = barRows(top.slice(0, 8).map((x) => ({ key: x.s.uf, title: `${x.s.name}: ${fmt(x.n)} focos`, value: x.n, text: `${fmt((100 * x.n) / total)}%` })));
}

/** Next 24 hours: municipalities most likely to see new fires tomorrow and cities where smoke is arriving. */
function renderNext() {
  const ign = state.ignition;
  const day = ign?.days?.find((d) => d.offset === 1) ?? ign?.days?.at(-1);
  if (day && state.geo) {
    const sample = cellSampler(day.cells, ign.grid.step, ign.grid.bbox);
    const seen = new Set();
    // Only municipalities without fires now: where already-burning places would
    // otherwise fill the list, since the model is near-certain fire persists there.
    const ranked = state.geo.municipalities
      .filter((m) => !state.areas?.municipalities[m.id]?.[0])
      .map((m) => ({ m, p: sample(m.label[0], m.label[1]), prev: state.areas?.municipalities[m.id]?.[1] ?? 0 }))
      .sort((x, y) => y.p - x.p)
      .filter(({ m }) => {
        // One municipality per model cell, so the list is not five neighbours.
        const k = `${Math.floor(m.label[0] / ign.grid.step)},${Math.floor(m.label[1] / ign.grid.step)}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 5);
    const byCode = new Map(state.geo.states.map((g) => [g.code, g]));
    $('#next-ignition-day').textContent = `· ${new Date(`${day.date}T12:00Z`).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })}`;
    $('#next-ignition').innerHTML = ranked
      .map(
        ({ m, p, prev }) =>
          `<li><button type="button" data-lat="${m.label[0]}" data-lon="${m.label[1]}">${esc(m.name)} <span class="place">${esc(byCode.get(Math.floor(m.id / 100000))?.uf ?? '')}</span></button><span class="v">${p >= 0.99 ? '>99' : fmt(p * 100)}%</span><span class="sub">sem focos nas últimas 24h${prev ? ` · ${fmt(prev)} nas 24h anteriores` : ''}</span></li>`,
      )
      .join('');
  }
  const arriving = brazilCities()
    .map((l) => {
      const next = l.smoke.slice(0, 24);
      const at = next.findIndex((v) => v >= SMOKE_ALERT);
      return { l, at, peak: Math.max(0, ...next) };
    })
    .filter((x) => x.at >= 0)
    .sort((x, y) => x.at - y.at || y.peak - x.peak)
    .slice(0, 5);
  $('#next-smoke').innerHTML = arriving.length
    ? arriving
        .map(
          ({ l, at, peak }) =>
            `<li><button type="button" data-id="${esc(l.id)}">${esc(l.name)} <span class="place">${esc(l.state)}</span></button><span class="v">${fmt(peak)} µg/m³</span><span class="sub">${at === 0 ? 'já acima de 25 µg/m³' : `a partir de ~${at}h (${time(Date.now() + at * 3600000)})`} · pico em 24h</span></li>`,
        )
        .join('')
    : `<li class="sub">Nenhuma cidade monitorada com fumaça acima de ${SMOKE_ALERT} µg/m³ nas próximas 24h.</li>`;
}
$('#next-ignition').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) map.setView([Number(b.dataset.lat), Number(b.dataset.lon)], Math.max(map.getZoom(), 8));
});
$('#next-smoke').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) showLocation(b.dataset.id);
});

const barRows = (list, { wide = false, max = list[0]?.value || 1 } = {}) =>
  list
    .map(
      (s) =>
        `<div class="bar-row ${wide ? 'wide' : ''}" title="${esc(s.title ?? s.key)}"><span class="k">${esc(s.key)}</span><div class="track"><div class="fill ${s.down ? 'down' : ''}" style="width:${(100 * Math.abs(s.value)) / Math.abs(max)}%"></div></div><span class="n ${s.cls ?? ''}">${s.text ?? fmt(s.value)}</span></div>`,
    )
    .join('');

function renderChanges() {
  const a = state.areas;
  if (!a || !state.geo) return;
  const byCode = new Map(state.geo.states.map((s) => [s.code, s]));
  const changes = Object.entries(a.states).map(([code, [n, prev]]) => ({ s: byCode.get(Number(code)), n, prev, d: n - prev }));
  const region = { Brasil: 0, N: 0, NE: 0, CO: 0, SE: 0, S: 0 };
  for (const c of changes) {
    if (!c.s) continue;
    region.Brasil += c.d;
    region[REGIONS_BR[String(c.s.code)[0]]] += c.d;
  }
  $('#change-regions').innerHTML = Object.entries(region)
    .map(([k, v]) => `<div><span class="h">${k}</span><span class="v ${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${signed(v)}</span></div>`)
    .join('');
  const ups = changes.filter((c) => c.d > 0).sort((x, y) => y.d - x.d).slice(0, 7);
  const downs = changes.filter((c) => c.d < 0).sort((x, y) => x.d - y.d).slice(0, 5);
  const max = Math.max(1, ...ups.map((c) => c.d), ...downs.map((c) => -c.d));
  const row = (c, down) => ({ key: c.s?.uf ?? '?', title: `${c.s?.name}: ${fmt(c.prev)} → ${fmt(c.n)} focos`, value: c.d, text: signed(c.d), cls: down ? 'down' : 'up', down });
  $('#change-up').innerHTML = barRows(ups.map((c) => row(c, false)), { max }) || '<p class="note">Nenhum estado com aumento.</p>';
  $('#change-down').innerHTML = barRows(downs.map((c) => row(c, true)), { max }) || '<p class="note">Nenhum estado com queda.</p>';

  const countries = Object.entries(a.countries)
    .map(([k, [n]]) => ({ key: countryPt(k), value: n }))
    .sort((x, y) => y.value - x.value)
    .slice(0, 10);
  $('#countries').innerHTML = barRows(countries, { wide: true });
  const all = Object.values(a.countries).reduce((t, e) => t + e[0], 0);
  const br = a.countries.Brasil?.[0] ?? 0;
  $('#share-note').innerHTML = all ? `Brasil tem <b>${fmt((100 * br) / all, 1)}%</b> dos focos únicos da área monitorada (${fmt(br)} de ${fmt(all)}), 24h` : '';
  const biomes = Object.entries(a.biomes ?? {})
    .map(([k, [n]]) => ({ key: k, value: n }))
    .sort((x, y) => y.value - x.value);
  $('#biomes').innerHTML = barRows(biomes, { wide: true });
}

function renderFilterOptions(stats) {
  const sel = $('#fire-filter');
  const current = sel.value;
  const opts = [['', 'Todos os países']];
  for (const b of stats.byBiome) opts.push([`biome:${b.name}`, `Brasil – bioma ${b.name}`]);
  for (const c of stats.byCountry) if (c.name) opts.push([`country:${c.name}`, c.name === 'Brasil' ? 'Brasil (todos os biomas)' : countryPt(c.name)]);
  sel.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  sel.value = opts.some(([v]) => v === current) ? current : '';
}

function renderStats(stats) {
  renderFilterOptions(stats);
  const today = new Date().toISOString().slice(0, 10);
  const dayLabel = (d) => new Date(`${d}T12:00Z`).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
  barChart(
    $('#daily-chart'),
    stats.days.map((d) => ({
      label: d.day.slice(8),
      value: d.detections,
      partial: d.day === today,
      tip: `<b>${dayLabel(d.day)}</b>${d.day === today ? ' (parcial)' : ''}<br>${fmt(d.detections)} detecções, todos os satélites<br>${fmt(d.reference)} pelo satélite de referência (${esc(stats.referenceSatellite)})`,
    })),
  );
  $('#daily-note').textContent = `${fmt(stats.last24h.clusters)} frentes de fogo ativas nas últimas 24h. Hoje (mais claro) ainda é parcial.`;
}

const KIND_LABEL = { 'aqi-current': 'Qualidade do ar', 'aqi-forecast': 'Previsão', 'aqi-rising': 'Piora rápida', 'smoke-plume': 'Fumaça', 'fire-nearby': 'Fogo próximo' };

function renderAlerts({ active }) {
  $('#alert-count').textContent = active.length;
  $('#foot-alerts').textContent = `${active.length} ${active.length === 1 ? 'alerta ativo' : 'alertas ativos'} · ${state.locations.length || '–'} locais monitorados`;
  $('#alerts').innerHTML =
    active
      .map(
        (a) => `<li style="--sev:${SEVERITY_COLORS[a.severity]}" data-loc="${esc(a.location_id)}">
          <div class="t">${esc(a.title)}</div>
          <div class="m">${esc(a.message)}</div>
          <div class="meta"><span class="pill" style="--c:${SEVERITY_COLORS[a.severity]}">${esc(KIND_LABEL[a.kind] ?? a.kind)}</span>desde ${time(a.created_at, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</div></li>`,
      )
      .join('') || '<li class="empty">Nenhum alerta ativo.</li>';
  $('#alerts').querySelectorAll('li[data-loc]').forEach((li) => li.addEventListener('click', () => showLocation(li.dataset.loc)));
  const top = active[0];
  const pill = $('#top-alert');
  pill.hidden = !top;
  if (top) {
    pill.style.setProperty('--sev', SEVERITY_COLORS[top.severity]);
    pill.innerHTML = `<span class="sev"></span><b>${esc(top.title)}</b><span class="when">· ${time(top.created_at)}</span>`;
    pill.onclick = () => showLocation(top.location_id);
  }
}

function renderCities() {
  const rows = [...state.locations].sort((a, b) => (b.aqi ?? -1) - (a.aqi ?? -1));
  $('#cities tbody').innerHTML = rows
    .map((l) => {
      const peak = Math.max(...l.forecast.map((f) => f.aqi ?? 0));
      const smoke = Math.max(0, ...l.smoke);
      return `<tr data-id="${esc(l.id)}"><td>${esc(l.name)}${l.watchpoint ? ' ★' : ''}<div class="place">${esc(l.country === 'Brasil' ? l.state : (l.country ?? ''))}</div></td><td>${aqiChip(l.aqi)}</td><td>${aqiChip(peak || null)}</td><td>${fmt(smoke)} µg/m³</td></tr>`;
    })
    .join('');
  $('#cities tbody').querySelectorAll('tr').forEach((tr) => tr.addEventListener('click', () => showLocation(tr.dataset.id)));
}

function renderModel(ign) {
  const m = ign?.metrics;
  const pct = (v) => (v == null ? '–' : `${fmt(v * 100)}%`);
  const COEF = {
    intercept: 'intercepto', fireYesterday: 'fogo ontem', fireNeighbours: 'fogo nos vizinhos', olderActivity: 'atividade anterior', downwindPressure: 'pressão a favor do vento',
    weatherDanger: 'risco meteorológico', 'danger×fire': 'risco × fogo', 'danger×neighbours': 'risco × vizinhos',
  };
  $('#model').innerHTML = m
    ? `<p class="lede">Regressão logística sobre histórico de fogo, propagação pelo vento e risco meteorológico, retreinada a cada atualização. Teste: treinada em ${m.trainDays} dias anteriores e avaliada em <b>${new Date(`${m.testDay}T12:00Z`).toLocaleDateString('pt-BR')}</b>.</p>
      <dl class="kv">
        <dt>AUC do modelo</dt><dd><span class="metric">${fmt(m.auc, 3)}</span></dd>
        <dt>AUC da persistência</dt><dd>${fmt(m.baselineAuc, 3)} <span class="note">“queimou ontem ⇒ queima hoje”</span></dd>
        <dt>Acertos no top-k</dt><dd>${pct(m.precisionAtK)} contra ${pct(m.baselinePrecisionAtK)} da persistência</dd>
        <dt>Células avaliadas</dt><dd>${fmt(m.cellsEvaluated)} (${fmt(m.fireCells)} com fogo)</dd>
      </dl>
      <details style="margin-top:8px"><summary class="note">Coeficientes</summary><dl class="kv">${Object.entries(ign.coefficients)
        .map(([k, v]) => `<dt>${esc(COEF[k] ?? k)}</dt><dd>${fmt(v, 3)}</dd>`)
        .join('')}</dl></details>`
    : '<p class="note">Modelo ainda não treinado (precisa de alguns dias de histórico).</p>';
}

function renderStatus(s) {
  const errs = Object.keys(s.errors);
  $('#coverage-note').textContent = s.firms
    ? 'Cobertura: América do Sul (INPE) + México, América Central e Caribe (NASA FIRMS).'
    : 'Cobertura de focos: América do Sul (INPE). Configure FIRMS_MAP_KEY no servidor para incluir México, América Central e Caribe.';
  $('#status').innerHTML = `${s.updated.fires ? `Focos atualizados às ${time(s.updated.fires)}` : 'Aguardando dados'}${errs.length ? ` · <span style="color:var(--accent)">problemas: ${esc(errs.join(', '))}</span>` : ''}`;
}

// ---------------------------------------------------------------- time bar

function hourLabel(h) {
  h = Math.round(h);
  const t = new Date(Date.now() + h * 3600000);
  return h ? `+${h}h · ${time(t, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : `Agora · ${time(t)}`;
}
$('#ticks').innerHTML = [0, 12, 24, 36, 48].map((h) => `<span>${h ? `+${h}h` : 'agora'}</span>`).join('');

// Weather and air-quality grids come in 3-hour steps; the smoke cloud is
// interpolated, so it moves smoothly at any fractional hour.
const GRID_STEP = 3;
let gridReq = 0;
let gridHour = null;
async function setHour(h, { force = false } = {}) {
  state.hour = h;
  $('#hour').value = h;
  $('#hour-label').textContent = hourLabel(h);
  $('#live').classList.toggle('on', h === 0);
  if (vector && state.metric === 'fumaca') vector.setOverlay(smokeOverlay(h));
  const gh = Math.round(h / GRID_STEP) * GRID_STEP;
  if (gh === gridHour && !force) return;
  gridHour = gh;
  const req = ++gridReq;
  const grid = await api(`grid?hours=${gh}`);
  if (req !== gridReq) return;
  state.grid = grid;
  drawWind();
  updateView();
}
$('#hour').addEventListener('input', (e) => {
  stopPlay();
  setHour(Number(e.target.value));
});
$('#live').addEventListener('click', () => {
  stopPlay();
  setHour(0);
});

// Playback: about 4 forecast hours per second, with a short pause at the end.
const PLAY_RATE = 4;
let playRaf = null;
function stopPlay() {
  cancelAnimationFrame(playRaf);
  playRaf = null;
  $('#play').textContent = '▶';
}
$('#play').addEventListener('click', () => {
  if (playRaf) return stopPlay();
  if (!METRICS[state.metric].timed) setMetric('fumaca');
  $('#play').textContent = '❚❚';
  let last = performance.now();
  let hold = 0;
  const tick = (now) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (hold > 0) {
      hold -= dt;
      if (hold <= 0) setHour(0);
    } else {
      const next = state.hour + dt * PLAY_RATE;
      if (next >= 48) {
        setHour(48);
        hold = 1.2;
      } else setHour(next);
    }
    playRaf = requestAnimationFrame(tick);
  };
  playRaf = requestAnimationFrame(tick);
});

// ---------------------------------------------------------------- controls

function setMetric(metric) {
  state.metric = metric;
  document.querySelectorAll('#metric-seg button').forEach((b) => b.classList.toggle('on', b.dataset.metric === metric));
  const more = $('#metric-more');
  const inMore = [...more.options].some((o) => o.value === metric);
  more.value = inMore ? metric : '';
  more.classList.toggle('on', inMore);
  updateView();
}
document.querySelectorAll('#metric-seg button').forEach((b) => b.addEventListener('click', () => setMetric(b.dataset.metric)));
$('#metric-more').addEventListener('change', (e) => e.target.value && setMetric(e.target.value));

document.querySelectorAll('[data-layer]').forEach((cb) => cb.addEventListener('change', syncLayers));
$('#layers-btn').addEventListener('click', () => {
  const panel = $('#layers');
  panel.hidden = !panel.hidden;
  $('#layers-btn').setAttribute('aria-expanded', String(!panel.hidden));
});
$('#fire-hours').addEventListener('change', loadFires);
$('#fire-filter').addEventListener('change', loadFires);
$('#wind-level').addEventListener('change', (e) => {
  state.windLevel = e.target.value;
  drawWind();
});

function fitRegion(key, animate = true) {
  const r = state.regions?.[key];
  if (!r) return;
  document.querySelectorAll('#region button').forEach((b) => b.classList.toggle('on', b.dataset.region === key));
  const bounds = [[r.bbox.south, r.bbox.west], [r.bbox.north, r.bbox.east]];
  // Leave room on the right for the call-out boxes of the small states.
  const opts = { paddingTopLeft: [10, 60], paddingBottomRight: [key === 'brazil' ? 110 : 10, 10] };
  animate ? map.flyToBounds(bounds, { ...opts, duration: 0.8 }) : map.fitBounds(bounds, opts);
}
document.querySelectorAll('#region button').forEach((b) => b.addEventListener('click', () => fitRegion(b.dataset.region)));

// Theme: follows the system unless the viewer picks one.
const savedTheme = (() => {
  try {
    return localStorage.getItem('theme');
  } catch {
    return null;
  }
})();
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
$('#theme-btn').addEventListener('click', () => {
  const next = dark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('theme', next);
  } catch {}
  if (map.hasLayer(layers.wind)) layers.wind.reset();
  renderStateShare();
  updateView();
});

// ---------------------------------------------------------------- alerts: live stream + notifications

function toast(a) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.style.setProperty('--sev', SEVERITY_COLORS[a.severity] ?? '#8a8680');
  el.innerHTML = `<b>${esc(a.title)}</b><div class="note">${esc(a.message)}</div>`;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 10000);
}

const notifyBtn = $('#notify-btn');
function syncNotifyBtn() {
  if (!('Notification' in window)) return (notifyBtn.hidden = true);
  notifyBtn.hidden = Notification.permission === 'granted';
}
notifyBtn.addEventListener('click', async () => {
  await Notification.requestPermission();
  syncNotifyBtn();
});
syncNotifyBtn();

function connectStream() {
  const es = new EventSource('/api/alerts/stream');
  es.addEventListener('alert', (e) => {
    const { type, alert } = JSON.parse(e.data);
    if (type !== 'resolved') {
      const title = `${type === 'escalated' ? 'Agravado: ' : ''}${alert.title}`;
      toast({ ...alert, title });
      if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body: alert.message, tag: alert.key });
    }
    api('alerts').then(renderAlerts);
  });
  es.onerror = () => {
    es.close();
    setTimeout(connectStream, 10000);
  };
}

// ---------------------------------------------------------------- boot

async function refreshLocations() {
  state.locations = (await api('locations')).locations;
  drawCities();
  renderCities();
  renderAirBand();
  renderNext();
}

async function refreshAll() {
  const [status, stats, alerts, clusters, ignition, smoke, areas, fires24] = await Promise.all([
    api('status'),
    api('stats'),
    api('alerts'),
    api('clusters?limit=250'),
    api('predictions/ignition'),
    api('predictions/smoke'),
    api('areas'),
    api(firesUrl(24, '')),
  ]);
  const firstLoad = !state.bbox;
  state.bbox = status.config.bbox;
  state.regions = status.config.regions;
  if (firstLoad) fitRegion('brazil', false);
  state.clusters = clusters.clusters;
  state.ignition = ignition;
  state.smoke = smoke;
  state.areas = areas;
  state.fires24 = rowsOf(fires24);
  state.stats = stats;
  renderStatus(status);
  renderStats(stats);
  renderModel(ignition);
  renderScoreboard();
  renderChanges();
  renderStateShare();
  drawSpread();
  await Promise.all([loadFires(), refreshLocations(), setHour(state.hour, { force: true })]);
  renderAlerts(alerts);
  syncLayers();
}

async function boot() {
  if (!state.geo) {
    state.geo = decodeGeo(await fetch('geo/mapa.json').then((r) => r.json()));
    vector = new VectorMap(state.geo, { onHover: hoverCard });
    vector.addTo(map);
  }
  try {
    await refreshAll();
  } catch (err) {
    console.error(err);
    $('#status').textContent = 'Aguardando a primeira atualização dos dados…';
    setTimeout(boot, 5000);
    return;
  }
  connectStream();
  setInterval(() => refreshAll().catch(console.error), 5 * 60000);
}
boot();
