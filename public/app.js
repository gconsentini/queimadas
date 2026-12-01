/* global L */
const $ = (sel) => document.querySelector(sel);
const api = (path) => fetch(`/api/${path}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status} ${path}`))));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (v, d = 0) => (v == null || Number.isNaN(v) ? '–' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }));
const titleCase = (s) => String(s ?? '').toLowerCase().replace(/(^|\s|-)\p{L}/gu, (m) => m.toUpperCase());
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---------------------------------------------------------------- color scales

// US EPA AQI categories (standard colours; always shown with a label).
const AQI = [
  { max: 50, label: 'Good', color: '#00a65a', light: false },
  { max: 100, label: 'Moderate', color: '#e5c300', light: true },
  { max: 150, label: 'Unhealthy for sensitive groups', color: '#ff7e00', light: true },
  { max: 200, label: 'Unhealthy', color: '#e3001b', light: false },
  { max: 300, label: 'Very unhealthy', color: '#8f3f97', light: false },
  { max: Infinity, label: 'Hazardous', color: '#7e0023', light: false },
];
const aqiCat = (v) => (v == null ? null : AQI.find((c) => v <= c.max));
const SEVERITY_COLORS = ['#00a65a', '#e5c300', '#ff7e00', '#e3001b', '#8f3f97', '#7e0023'];

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
function ramp(stops) {
  const s = stops.map(([t, c]) => [t, hex(c)]);
  return (t) => {
    t = Math.min(1, Math.max(0, t));
    for (let k = 1; k < s.length; k++) {
      if (t <= s[k][0]) {
        const [t0, a] = s[k - 1];
        const [t1, b] = s[k];
        const f = (t - t0) / (t1 - t0 || 1);
        return a.map((x, i) => Math.round(x + (b[i] - x) * f));
      }
    }
    return s.at(-1)[1];
  };
}
const css = (rgb) => `rgb(${rgb.join(',')})`;

// One hue family per magnitude field, light → dark.
const FIELDS = {
  smoke: { label: 'Fire smoke PM2.5 (model)', unit: 'µg/m³', min: 0, max: 80, alpha: (t) => (t < 0.02 ? 0 : Math.min(0.85, 0.35 + t)), ramp: ramp([[0, '#c9bfb6'], [0.3, '#8f7f78'], [0.65, '#5b4250'], [1, '#2a1830']]) },
  ignition: { label: 'Probability of fire in cell', unit: '%', min: 0, max: 1, scale: 100, alpha: (t) => (t < 0.03 ? 0 : 0.25 + 0.55 * t), ramp: ramp([[0, '#fde68a'], [0.4, '#f59e0b'], [0.75, '#dc2626'], [1, '#7f1d1d']]) },
  danger: { label: 'Fire weather danger index', unit: '', min: 0, max: 1, alpha: () => 0.55, ramp: ramp([[0, '#fef9c3'], [0.4, '#fbbf24'], [0.7, '#ea580c'], [1, '#7c2d12']]) },
  temp: { label: 'Temperature', unit: '°C', min: 18, max: 40, alpha: () => 0.5, ramp: ramp([[0, '#fff1e6'], [0.5, '#fb923c'], [1, '#9a3412']]) },
  rh: { label: 'Relative humidity', unit: '%', min: 20, max: 100, alpha: () => 0.5, ramp: ramp([[0, '#eff6ff'], [0.5, '#60a5fa'], [1, '#1e3a8a']]) },
  pm25: { label: 'PM2.5 (CAMS forecast)', unit: 'µg/m³', min: 0, max: 100, alpha: (t) => 0.2 + 0.5 * t, ramp: ramp([[0, '#ede9fe'], [0.5, '#8b5cf6'], [1, '#3b0764']]) },
  aqi: { label: 'US AQI (CAMS forecast)', unit: '', categorical: true },
};

// ---------------------------------------------------------------- state

const state = {
  hour: 0,
  field: 'smoke',
  windLevel: '10m',
  grid: null,
  ignition: null,
  smoke: null,
  clusters: [],
  locations: [],
  bbox: null,
};

// ---------------------------------------------------------------- map

const map = L.map('map', { preferCanvas: true, zoomControl: false, worldCopyJump: false }).setView([-15, -60], 4);
L.control.zoom({ position: 'bottomright' }).addTo(map);
const dark = matchMedia('(prefers-color-scheme: dark)').matches;
const basemap = `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_${dark ? 'Dark' : 'Light'}_Gray_Base/MapServer/tile/{z}/{y}/{x}`;
L.tileLayer(basemap, { attribution: 'Tiles &copy; Esri · Data: INPE, Open-Meteo, CAMS', maxZoom: 16 }).addTo(map);
L.tileLayer(basemap.replace('_Base/', '_Reference/'), { maxZoom: 16, pane: 'shadowPane' }).addTo(map);

map.createPane('field').style.zIndex = 350;
map.createPane('spread').style.zIndex = 420;
const fireRenderer = L.canvas({ padding: 0.3 });
const layers = {
  fires: L.layerGroup().addTo(map),
  spread: L.layerGroup().addTo(map),
  wind: L.layerGroup().addTo(map),
  cities: L.layerGroup().addTo(map),
};
let fieldOverlay = null;

// Raster of a scalar field drawn on a canvas aligned with Web-Mercator rows.
function drawField() {
  if (fieldOverlay) {
    fieldOverlay.remove();
    fieldOverlay = null;
  }
  const spec = FIELDS[state.field];
  if (!spec || !state.bbox) return renderLegend();
  const sampler = fieldSampler(state.field);
  if (!sampler) return renderLegend();
  const { south, north, west, east } = state.bbox;
  // ~0.15° per pixel, capped so large domains stay fast.
  const W = Math.min(640, Math.round((east - west) / 0.15));
  const H = Math.min(640, Math.round((north - south) / 0.15));
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(W, H);
  const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const yN = merc(north);
  const yS = merc(south);
  for (let py = 0; py < H; py++) {
    const y = yN - ((py + 0.5) / H) * (yN - yS);
    const lat = (Math.atan(Math.sinh(y)) * 180) / Math.PI;
    for (let px = 0; px < W; px++) {
      const lon = west + ((px + 0.5) / W) * (east - west);
      const v = sampler(lat, lon);
      if (v == null) continue;
      let rgb;
      let a;
      if (spec.categorical) {
        const c = aqiCat(v);
        rgb = hex(c.color);
        a = 0.45;
      } else {
        const t = (v - spec.min) / (spec.max - spec.min);
        rgb = spec.ramp(t);
        a = spec.alpha(Math.min(1, Math.max(0, t)));
      }
      const o = (py * W + px) * 4;
      img.data[o] = rgb[0];
      img.data[o + 1] = rgb[1];
      img.data[o + 2] = rgb[2];
      img.data[o + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  fieldOverlay = L.imageOverlay(canvas.toDataURL(), [[south, west], [north, east]], { pane: 'field', opacity: 1, interactive: false }).addTo(map);
  renderLegend();
}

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
    return (
      arr[r0 * cols + c0] * (1 - dr) * (1 - dc) + arr[r0 * cols + c1] * (1 - dr) * dc + arr[r1 * cols + c0] * dr * (1 - dc) + arr[r1 * cols + c1] * dr * dc
    );
  };
}

function nodeSampler(key) {
  const g = state.grid;
  if (!g) return null;
  const lats = [...new Set(g.nodes.map((n) => n.lat))];
  const lons = [...new Set(g.nodes.map((n) => n.lon))];
  const val = (i, j) => g.nodes[i * lons.length + j]?.[key];
  return (lat, lon) => {
    const fi = Math.min(Math.max((lat - lats[0]) / g.step, 0), lats.length - 1);
    const fj = Math.min(Math.max((lon - lons[0]) / g.step, 0), lons.length - 1);
    const i0 = Math.floor(fi);
    const j0 = Math.floor(fj);
    const i1 = Math.min(i0 + 1, lats.length - 1);
    const j1 = Math.min(j0 + 1, lons.length - 1);
    let s = 0;
    let w = 0;
    for (const [i, j, ww] of [[i0, j0, (1 - (fi - i0)) * (1 - (fj - j0))], [i0, j1, (1 - (fi - i0)) * (fj - j0)], [i1, j0, (fi - i0) * (1 - (fj - j0))], [i1, j1, (fi - i0) * (fj - j0)]]) {
      const v = val(i, j);
      if (v == null || ww === 0) continue;
      s += v * ww;
      w += ww;
    }
    return w ? s / w : null;
  };
}

function fieldSampler(name) {
  if (name === 'smoke') {
    const snap = nearestSmokeSnapshot();
    return snap && cellSampler(snap.cells, state.smoke.grid.step, state.smoke.grid.bbox);
  }
  if (name === 'ignition') {
    const day = ignitionDay();
    return day && cellSampler(day.cells, state.ignition.grid.step, state.ignition.grid.bbox);
  }
  return nodeSampler(name);
}

function nearestSmokeSnapshot() {
  const snaps = state.smoke?.snapshots ?? [];
  return snaps.reduce((best, s) => (!best || Math.abs(s.hours - state.hour) < Math.abs(best.hours - state.hour) ? s : best), null);
}

function ignitionDay() {
  const days = state.ignition?.days ?? [];
  const now = new Date();
  const offset = Math.floor((now.getUTCHours() + state.hour) / 24);
  return days.find((d) => d.offset === offset) ?? days[0];
}

function renderLegend() {
  const spec = FIELDS[state.field];
  const el = $('#legend');
  if (!spec) return (el.innerHTML = '');
  if (spec.categorical) {
    el.innerHTML = `<div>${spec.label}</div><div class="cats">${AQI.map((c) => `<span class="pill" style="--c:${c.color}">${c.label}${c.max < Infinity ? ` (≤${c.max})` : ''}</span>`).join('')}</div>`;
    return;
  }
  const stops = [0, 0.25, 0.5, 0.75, 1].map((t) => `${css(spec.ramp(t))} ${t * 100}%`).join(',');
  const s = spec.scale ?? 1;
  let extra = '';
  if (state.field === 'ignition') {
    const d = ignitionDay();
    extra = d ? `<div class="note">For ${d.date} (UTC day)</div>` : '';
  }
  if (state.field === 'smoke') {
    const snap = nearestSmokeSnapshot();
    extra = snap ? `<div class="note">+${snap.hours}h · ${new Date(snap.time).toLocaleString()}</div>` : '';
  }
  el.innerHTML = `<div>${spec.label}</div><div class="ramp" style="background:linear-gradient(90deg,${stops})"></div>
    <div class="ends"><span>${fmt(spec.min * s)} ${spec.unit}</span><span>${fmt(spec.max * s)}+ ${spec.unit}</span></div>${extra}`;
}

// ---------------------------------------------------------------- fires & spread

const ageColor = (h) => (h <= 3 ? '#fde047' : h <= 12 ? '#fb923c' : h <= 24 ? '#dc2626' : '#7f1d1d');

async function loadFires() {
  const hours = $('#fire-hours').value;
  const filter = $('#fire-filter').value;
  const data = await api(`fires?hours=${hours}&filter=${encodeURIComponent(filter)}`);
  layers.fires.clearLayers();
  const col = Object.fromEntries(data.columns.map((c, i) => [c, i]));
  for (const r of data.rows) {
    const frp = r[col.frp] ?? 5;
    L.circleMarker([r[col.lat], r[col.lon]], {
      renderer: fireRenderer,
      radius: Math.min(9, 2 + Math.sqrt(frp) / 3),
      color: '#450a0a',
      weight: 0.5,
      fillColor: ageColor(r[col.ageHours]),
      fillOpacity: 0.9,
    })
      .bindPopup(
        `<b>${r[col.municipality] ? `${esc(titleCase(r[col.municipality]))} – ${esc(titleCase(r[col.state]))}` : 'Active fire'}</b><br>
         ${esc(r[col.country] ?? '')}${r[col.biome] ? ` · ${esc(r[col.biome])}` : ''} · ${esc(r[col.satellite])}<br>
         Detected ${fmt(r[col.ageHours], 1)} h ago<br>
         FRP: ${fmt(r[col.frp], 1)} MW · Days without rain: ${fmt(r[col.daysNoRain])}<br>
         INPE fire risk: ${r[col.fireRisk] == null ? '–' : fmt(r[col.fireRisk] * 100) + '%'}`,
      )
      .addTo(layers.fires);
  }
}

function drawSpread() {
  layers.spread.clearLayers();
  // Largest clusters only, to keep the map readable.
  const top = state.clusters.filter((c) => c.horizons.length).slice(0, 250);
  for (const c of top) {
    [...c.horizons].reverse().forEach((h, k) => {
      L.polygon(h.polygon, {
        pane: 'spread',
        color: '#b91c1c',
        weight: 1,
        dashArray: k === 0 ? '4 3' : null,
        fillColor: '#ef4444',
        fillOpacity: 0.08 + 0.06 * k,
      })
        .bindPopup(clusterPopup(c))
        .addTo(layers.spread);
    });
  }
}

function clusterPopup(c) {
  const rows = c.horizons
    .map((h) => `<tr><td>+${h.hours}h</td><td>${fmt(h.headKm, 1)} km</td><td>${fmt(h.windKmh)} km/h from ${compass(h.windFrom)}</td><td>${fmt(h.danger, 2)}</td></tr>`)
    .join('');
  const where = c.municipality ? `${esc(titleCase(c.municipality))}/${esc(titleCase(c.state))}` : esc(c.country ?? '');
  return `<b>Fire cluster – ${where}</b><br>
    ${c.detections} detections · ${fmt(c.frp)} MW${c.biome ? ` · ${esc(c.biome)}` : ''}<br>
    Last seen ${new Date(c.lastSeen).toLocaleString()}<br>
    <table style="margin-top:6px;font-size:12px"><tr><th>Horizon</th><th>Head advance</th><th>Wind</th><th>Danger</th></tr>${rows}</table>
    <small>Ellipses: projected burned area envelope (heuristic model).</small>`;
}

const compass = (deg) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((deg % 360) + 360) % 360 / 45) % 8];

// ---------------------------------------------------------------- wind

function drawWind() {
  layers.wind.clearLayers();
  if (!state.grid) return;
  const ink = dark ? '#d6d3d1' : '#44403c';
  for (const n of state.grid.nodes) {
    const sp = state.windLevel === '10m' ? n.windSpeed : n.wind850Speed;
    const dir = state.windLevel === '10m' ? n.windDir : n.wind850Dir;
    if (sp == null || dir == null) continue;
    const len = 10 + Math.min(26, sp * 0.9);
    const rot = (dir + 180) % 360; // arrow points where the air goes
    const svg = `<svg width="44" height="44" viewBox="-22 -22 44 44" style="transform:rotate(${rot}deg)">
      <line x1="0" y1="${len / 2}" x2="0" y2="${-len / 2}" stroke="${ink}" stroke-width="1.5" stroke-linecap="round" opacity="0.7"/>
      <path d="M0 ${-len / 2 - 2} l-4 7 h8 z" fill="${ink}" opacity="0.7"/></svg>`;
    L.marker([n.lat, n.lon], {
      icon: L.divIcon({ className: 'wind-arrow', html: svg, iconSize: [44, 44], iconAnchor: [22, 22] }),
      interactive: false,
      keyboard: false,
    }).addTo(layers.wind);
  }
}

// ---------------------------------------------------------------- cities

function drawCities() {
  layers.cities.clearLayers();
  for (const loc of state.locations) {
    const c = aqiCat(loc.aqi);
    const html = `<div class="city-marker ${c?.light ? 'light' : ''} ${loc.watchpoint ? 'watch' : ''}" style="background:${c?.color ?? '#78716c'}">${loc.aqi == null ? '?' : Math.round(loc.aqi)}</div>`;
    L.marker([loc.lat, loc.lon], {
      icon: L.divIcon({ className: '', html, iconSize: [34, 24], iconAnchor: [17, 12] }),
      title: `${loc.name}: AQI ${fmt(loc.aqi)}`,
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

const tip = $('#tooltip');
function showTip(evt, html) {
  tip.innerHTML = html;
  tip.hidden = false;
  const x = Math.min(evt.clientX + 12, innerWidth - tip.offsetWidth - 8);
  tip.style.left = `${x}px`;
  tip.style.top = `${evt.clientY + 12}px`;
}
const hideTip = () => (tip.hidden = true);

/** Single-series column chart with hover tooltips. data: [{label, value, tip}] */
function barChart(el, data, { height = 120 } = {}) {
  const W = 340;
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
    el.innerHTML = '<p class="note">No data.</p>';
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
    ${xticks.map((t, i) => `<g class="axis"><text x="${x(t)}" y="${height - 4}" text-anchor="${['start', 'middle', 'end'][i]}">${t.toLocaleString([], { weekday: 'short', hour: '2-digit' })}</text></g>`).join('')}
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
    showTip(e, `${p.t.toLocaleString([], { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}<br><b>${fmt(p.v, unit ? 1 : 0)} ${unit}</b>${p.extra ?? ''}`);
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
const compact = (v) => (v >= 1000 ? `${fmt(v / 1000, v % 1000 ? 1 : 0)}k` : fmt(v));

// ---------------------------------------------------------------- detail panel

function openDetail(html) {
  $('#detail-body').innerHTML = html;
  $('#detail').hidden = false;
}
$('#detail-close').addEventListener('click', () => ($('#detail').hidden = true));

function aqiChip(v) {
  const c = aqiCat(v);
  return `<span class="aqi-chip ${c?.light ? 'light' : ''}" style="--c:${c?.color ?? '#78716c'}" title="${esc(c?.label ?? 'no data')}">${v == null ? '–' : Math.round(v)}</span>`;
}

function showLocation(id) {
  const loc = state.locations.find((l) => l.id === id);
  if (!loc) return;
  map.setView([loc.lat, loc.lon], Math.max(map.getZoom(), 7));
  const now = Date.now();
  openDetail(`
    <p class="title">${esc(loc.name)}${loc.state ? ` – ${esc(loc.state)}` : ''}${loc.country && loc.country !== 'Brasil' ? `, ${esc(loc.country)}` : ''}</p>
    <div>${aqiChip(loc.aqi)} <span class="note">${esc(loc.level?.label ?? 'No data')}</span></div>
    <dl class="kv" style="margin-top:8px">
      <dt>PM2.5</dt><dd>${fmt(loc.pm25, 1)} µg/m³</dd>
      <dt>CO</dt><dd>${fmt(loc.co)} µg/m³</dd>
      <dt>Temperature</dt><dd>${fmt(loc.temp, 1)} °C</dd>
      <dt>Humidity</dt><dd>${fmt(loc.rh)} %</dd>
      <dt>Fire clusters ≤100 km</dt><dd>${loc.nearbyFires}</dd>
      ${loc.watchpoint ? `<dt>Alert threshold</dt><dd>AQI ${loc.threshold}</dd>` : ''}
    </dl>
    <h3>US AQI forecast, next 48h (CAMS)</h3>
    <div class="chart" id="c-aqi"></div>
    <h3>Fire smoke PM2.5, next 48h (transport model)</h3>
    <div class="chart" id="c-smoke"></div>
    <h3>AQI, recent history</h3>
    <div class="chart" id="c-hist"></div>
    ${loc.watchpoint ? `<button class="btn" id="wp-del" type="button" style="margin-top:10px">Remove watch point</button>` : ''}
  `);
  lineChart($('#c-aqi'), loc.forecast.map((f) => ({ t: new Date(f.t), v: f.aqi, extra: ` · PM2.5 ${fmt(f.pm25, 1)} µg/m³` })), { ref: 100, refLabel: 'AQI 100' });
  lineChart($('#c-smoke'), loc.smoke.map((v, h) => ({ t: new Date(now + h * 3600000), v })), { unit: 'µg/m³', ref: 25, refLabel: 'alert 25 µg/m³', minMax: 30, color: '#6b5560' });
  lineChart($('#c-hist'), loc.history.map((r) => ({ t: new Date(r.time), v: r.aqi })), { ref: 100, refLabel: 'AQI 100' });
  $('#wp-del')?.addEventListener('click', async () => {
    await fetch(`/api/watchpoints/${loc.id.replace('wp-', '')}`, { method: 'DELETE' });
    $('#detail').hidden = true;
    refreshLocations();
  });
}

async function showPoint(lat, lon) {
  openDetail('<p class="note">Loading…</p>');
  const p = await api(`point?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
  const w = p.weather;
  openDetail(`
    <p class="title">${fmt(lat, 3)}, ${fmt(lon, 3)}</p>
    ${p.inArea ? '' : '<p class="note">Outside the monitored area: values are extrapolated from the nearest grid edge.</p>'}
    <div>${aqiChip(p.air.aqi)} <span class="note">${esc(p.air.level?.label ?? 'No data')} (CAMS, interpolated)</span></div>
    <dl class="kv" style="margin-top:8px">
      <dt>PM2.5</dt><dd>${fmt(p.air.pm25, 1)} µg/m³</dd>
      <dt>Aerosol optical depth</dt><dd>${fmt(p.air.aod, 2)}</dd>
      <dt>Temperature</dt><dd>${fmt(w.temp, 1)} °C</dd>
      <dt>Humidity</dt><dd>${fmt(w.rh)} %</dd>
      <dt>Wind</dt><dd>${w.wind ? `${fmt(w.wind.speed)} km/h from ${compass(w.wind.from)}` : '–'}</dd>
      <dt>Angström index</dt><dd>${fmt(w.angstrom, 2)} ${w.angstrom != null && w.angstrom < 2.5 ? '(fire-prone)' : ''}</dd>
    </dl>
    <h3>Probability of fire in this 0.5° cell</h3>
    <dl class="kv">${p.ignition.map((d) => `<dt>${esc(d.date)}</dt><dd><b>${fmt(d.probability * 100)}%</b> · weather danger ${fmt(d.danger, 2)}</dd>`).join('')}</dl>
    <h3>Fire smoke PM2.5 (transport model)</h3>
    <div class="chart" id="c-psmoke"></div>
    <h3>US AQI forecast (CAMS)</h3>
    <div class="chart" id="c-paqi"></div>
    <h3>Nearest active fires</h3>
    <dl class="kv">${p.nearestFires.map((c) => `<dt>${fmt(c.distanceKm)} km</dt><dd>${esc(c.municipality ? titleCase(c.municipality) : c.country)} · ${fmt(c.frp)} MW · ${c.detections} det.</dd>`).join('') || '<dd>None</dd>'}</dl>
    <form class="watch-form" id="watch-form">
      <input name="name" placeholder="Name this place" required maxlength="80" aria-label="Watch point name" />
      <input name="threshold" type="number" min="1" max="500" value="101" style="max-width:64px" aria-label="AQI threshold" title="Alert when AQI reaches" />
      <button class="btn primary" type="submit">Watch</button>
    </form>
    <p class="note">Get alerts for this place when AQI reaches the threshold, smoke is forecast, or fires get close.</p>
  `);
  const now = Date.now();
  lineChart($('#c-psmoke'), p.smoke.map((s) => ({ t: new Date(now + s.hours * 3600000), v: s.pm25 })), { unit: 'µg/m³', ref: 25, refLabel: 'alert 25 µg/m³', minMax: 30, color: '#6b5560' });
  lineChart($('#c-paqi'), p.aqiForecast.map((f) => ({ t: new Date(f.t), v: f.aqi })), { ref: 100, refLabel: 'AQI 100' });
  $('#watch-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const res = await fetch('/api/watchpoints', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: fd.get('name'), lat, lon, threshold: Number(fd.get('threshold')) }),
    });
    if (res.ok) {
      toast({ severity: 1, title: 'Watch point added', message: `${fd.get('name')} will be evaluated in a few seconds.` });
      setTimeout(refreshLocations, 4000);
    }
  });
}

map.on('click', (e) => showPoint(e.latlng.lat, e.latlng.lng));

// ---------------------------------------------------------------- sidebar

const barRows = (list, n = 8) => {
  const max = list[0]?.count ?? 1;
  return list
    .slice(0, n)
    .map((s) => `<div class="bar-row"><span>${esc(titleCase(s.name))}</span><div class="track"><div class="fill" style="width:${(100 * s.count) / max}%"></div></div><span class="n">${fmt(s.count)}</span></div>`)
    .join('');
};

function renderFilterOptions(stats) {
  const sel = $('#fire-filter');
  const current = sel.value;
  const opts = [['', 'All countries']];
  for (const b of stats.byBiome) opts.push([`biome:${b.name}`, `Brazil – ${b.name} biome`]);
  for (const c of stats.byCountry) if (c.name) opts.push([`country:${c.name}`, c.name === 'Brasil' ? 'Brazil (all biomes)' : c.name]);
  sel.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  sel.value = opts.some(([v]) => v === current) ? current : '';
}

function renderStats(stats) {
  const amazon = stats.byBiome.find((b) => b.name === 'Amazônia')?.count ?? 0;
  const brazil = stats.byCountry.find((b) => b.name === 'Brasil')?.count ?? 0;
  renderFilterOptions(stats);
  $('#tiles').innerHTML = [
    [stats.last24h.detections, 'detections, all countries'],
    [brazil, 'in Brazil'],
    [amazon, 'in the Amazon biome'],
  ]
    .map(([v, l]) => `<div class="tile"><div class="v">${fmt(v)}</div><div class="l">${l}</div></div>`)
    .join('');
  const today = new Date().toISOString().slice(0, 10);
  barChart(
    $('#daily-chart'),
    stats.days.map((d) => ({
      label: d.day.slice(8),
      value: d.detections,
      partial: d.day === today,
      tip: `<b>${d.day}</b>${d.day === today ? ' (so far)' : ''}<br>${fmt(d.detections)} detections, all satellites<br>${fmt(d.reference)} by reference satellite (${esc(stats.referenceSatellite)})`,
    })),
  );
  $('#daily-note').textContent = `All satellites, whole monitored area. ${fmt(stats.last24h.clusters)} active fire clusters in the last 24h. Today (faded) is partial.`;
  $('#countries').innerHTML = barRows(stats.byCountry.map((c) => ({ ...c, name: c.name === 'Brasil' ? 'Brazil' : c.name })));
  $('#states').innerHTML = barRows(stats.byState);
}

const KIND_LABEL = { 'aqi-current': 'Air quality', 'aqi-forecast': 'Forecast', 'aqi-rising': 'Rising', 'smoke-plume': 'Smoke plume', 'fire-nearby': 'Fire nearby' };

function renderAlerts({ active }) {
  $('#alert-count').textContent = active.length;
  $('#alerts').innerHTML =
    active
      .map(
        (a) => `<li style="--sev:${SEVERITY_COLORS[a.severity]}" data-lat="${a.lat}" data-lon="${a.lon}" data-loc="${esc(a.location_id)}">
          <div class="t"><span class="pill" style="--c:${SEVERITY_COLORS[a.severity]}">${esc(KIND_LABEL[a.kind] ?? a.kind)}</span>${esc(a.title)}</div>
          <div class="m">${esc(a.message)}</div>
          <div class="meta">since ${new Date(a.created_at).toLocaleString()}</div></li>`,
      )
      .join('') || '<li class="empty">No active alerts.</li>';
  $('#alerts').querySelectorAll('li[data-loc]').forEach((li) => li.addEventListener('click', () => showLocation(li.dataset.loc)));
}

function renderCities() {
  const rows = [...state.locations].sort((a, b) => (b.aqi ?? -1) - (a.aqi ?? -1));
  $('#cities tbody').innerHTML = rows
    .map((l) => {
      const peak = Math.max(...l.forecast.map((f) => f.aqi ?? 0));
      const smoke = Math.max(0, ...l.smoke);
      return `<tr data-id="${esc(l.id)}"><td>${esc(l.name)}${l.watchpoint ? ' ★' : ''}<div class="note" style="margin:0">${esc(l.country === 'Brasil' ? l.state : l.country ?? '')}</div></td><td>${aqiChip(l.aqi)}</td><td>${aqiChip(peak || null)}</td><td>${fmt(smoke)} µg/m³</td></tr>`;
    })
    .join('');
  $('#cities tbody').querySelectorAll('tr').forEach((tr) => tr.addEventListener('click', () => showLocation(tr.dataset.id)));
}

function renderModel(ign) {
  const m = ign?.metrics;
  const pct = (v) => (v == null ? '–' : `${fmt(v * 100)}%`);
  $('#model').innerHTML = m
    ? `<p class="note" style="margin-top:0">A logistic regression on fire history, wind-driven spread and weather danger, retrained every refresh. Back-test: trained on ${m.trainDays} earlier days, scored on <b>${esc(m.testDay)}</b>.</p>
      <dl class="kv">
        <dt>AUC (model)</dt><dd><span class="metric">${fmt(m.auc, 3)}</span></dd>
        <dt>AUC (persistence)</dt><dd>${fmt(m.baselineAuc, 3)} <span class="note">“burned yesterday ⇒ burns today”</span></dd>
        <dt>Hit rate @ top-k</dt><dd>${pct(m.precisionAtK)} vs ${pct(m.baselinePrecisionAtK)} baseline</dd>
        <dt>Cells evaluated</dt><dd>${fmt(m.cellsEvaluated)} (${fmt(m.fireCells)} with fire)</dd>
      </dl>
      <details style="margin-top:8px"><summary class="note">Coefficients</summary><dl class="kv">${Object.entries(ign.coefficients)
        .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${fmt(v, 3)}</dd>`)
        .join('')}</dl></details>`
    : '<p class="note">Model not trained yet (needs a few days of history).</p>';
}

function renderStatus(s) {
  const t = s.updated.fires ? new Date(s.updated.fires).toLocaleTimeString() : '–';
  const errs = Object.keys(s.errors);
  $('#coverage-note').textContent = s.firms
    ? 'Coverage: South America (INPE) + Mexico, Central America & Caribbean (NASA FIRMS).'
    : 'Coverage: South America (INPE). Set FIRMS_MAP_KEY on the server to add Mexico, Central America & the Caribbean.';
  $('#status').innerHTML = `Hotspots updated ${t}${errs.length ? ` · <span style="color:var(--accent)">issues: ${esc(errs.join(', '))}</span>` : ''}`;
}

// ---------------------------------------------------------------- time slider

function hourLabel(h) {
  if (!h) return 'now';
  return `+${h}h · ${new Date(Date.now() + h * 3600000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`;
}

let gridReq = 0;
async function setHour(h) {
  state.hour = h;
  $('#hour-label').textContent = hourLabel(h);
  const req = ++gridReq;
  const grid = await api(`grid?hours=${h}`);
  if (req !== gridReq) return;
  state.grid = grid;
  drawWind();
  drawField();
}
$('#hour').addEventListener('input', (e) => setHour(Number(e.target.value)));

let playTimer = null;
$('#play').addEventListener('click', () => {
  if (playTimer) {
    clearInterval(playTimer);
    playTimer = null;
    $('#play').textContent = '▶';
    return;
  }
  $('#play').textContent = '❚❚';
  playTimer = setInterval(() => {
    const el = $('#hour');
    const next = (Number(el.value) + 3) % 51;
    el.value = next;
    setHour(next);
  }, 1200);
});

// ---------------------------------------------------------------- controls

document.querySelectorAll('[data-layer]').forEach((cb) =>
  cb.addEventListener('change', () => (cb.checked ? layers[cb.dataset.layer].addTo(map) : layers[cb.dataset.layer].remove())),
);
$('#fire-hours').addEventListener('change', loadFires);
$('#fire-filter').addEventListener('change', loadFires);
$('#region').addEventListener('change', (e) => {
  const r = state.regions?.[e.target.value];
  if (r) map.flyToBounds([[r.bbox.south, r.bbox.west], [r.bbox.north, r.bbox.east]], { duration: 0.8 });
});
$('#wind-level').addEventListener('change', (e) => {
  state.windLevel = e.target.value;
  drawWind();
});
$('#field').addEventListener('change', (e) => {
  state.field = e.target.value;
  drawField();
});

// ---------------------------------------------------------------- alerts: live stream + notifications

function toast(a) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.style.setProperty('--sev', SEVERITY_COLORS[a.severity] ?? '#78716c');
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
      const title = `${type === 'escalated' ? 'Escalated: ' : ''}${alert.title}`;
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
}

async function refreshAll() {
  const [status, stats, alerts, clusters, ignition, smoke] = await Promise.all([
    api('status'),
    api('stats'),
    api('alerts'),
    api('clusters'),
    api('predictions/ignition'),
    api('predictions/smoke'),
  ]);
  const firstLoad = !state.bbox;
  state.bbox = status.config.bbox;
  state.regions = status.config.regions;
  if (firstLoad) {
    const r = state.regions[$('#region').value];
    map.fitBounds([[r.bbox.south, r.bbox.west], [r.bbox.north, r.bbox.east]]);
  }
  state.clusters = clusters.clusters;
  state.ignition = ignition;
  state.smoke = smoke;
  renderStatus(status);
  renderStats(stats);
  renderAlerts(alerts);
  renderModel(ignition);
  drawSpread();
  await Promise.all([loadFires(), refreshLocations(), setHour(state.hour)]);
}

async function boot() {
  try {
    await refreshAll();
  } catch (err) {
    $('#status').textContent = 'Waiting for the first data refresh…';
    setTimeout(boot, 5000);
    return;
  }
  connectStream();
  setInterval(() => refreshAll().catch(console.error), 5 * 60000);
}
boot();
