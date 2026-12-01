/* global L */
// Animated wind: particles that drift with the wind field and leave fading
// trails, drawn on their own canvas above the choropleth. The field is
// resampled onto a coarse screen grid whenever the view or the wind changes,
// so each frame is just a bilinear lookup per particle.

const CELL = 10; // px between velocity samples
const MAX_AGE = 90; // frames before a particle respawns
const FADE = 0.93; // trail opacity kept per frame
const SPEED = 0.045; // px per frame for each km/h of wind
const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Bilinear wind sampler over grid nodes; returns [u, v] in km/h (towards east, north) or null. */
function windSampler(grid, level) {
  const lats = [...new Set(grid.nodes.map((n) => n.lat))];
  const lons = [...new Set(grid.nodes.map((n) => n.lon))];
  const u = new Float32Array(grid.nodes.length).fill(NaN);
  const v = new Float32Array(grid.nodes.length).fill(NaN);
  grid.nodes.forEach((n, i) => {
    const sp = level === '10m' ? n.windSpeed : n.wind850Speed;
    const dir = level === '10m' ? n.windDir : n.wind850Dir;
    if (sp == null || dir == null) return;
    // Meteorological direction is where the wind comes from.
    const rad = (dir * Math.PI) / 180;
    u[i] = -sp * Math.sin(rad);
    v[i] = -sp * Math.cos(rad);
  });
  return (lat, lon) => {
    const fi = (lat - lats[0]) / grid.step;
    const fj = (lon - lons[0]) / grid.step;
    if (fi < 0 || fj < 0 || fi > lats.length - 1 || fj > lons.length - 1) return null;
    const i0 = Math.floor(fi);
    const j0 = Math.floor(fj);
    const i1 = Math.min(i0 + 1, lats.length - 1);
    const j1 = Math.min(j0 + 1, lons.length - 1);
    const di = fi - i0;
    const dj = fj - j0;
    let su = 0;
    let sv = 0;
    let w = 0;
    for (const [i, j, ww] of [[i0, j0, (1 - di) * (1 - dj)], [i0, j1, (1 - di) * dj], [i1, j0, di * (1 - dj)], [i1, j1, di * dj]]) {
      const k = i * lons.length + j;
      if (ww === 0 || Number.isNaN(u[k])) continue;
      su += u[k] * ww;
      sv += v[k] * ww;
      w += ww;
    }
    return w > 0.25 ? [su / w, sv / w] : null;
  };
}

export const FlowLayer = L.Layer.extend({
  initialize() {
    this.sampler = null;
    this.particles = [];
  },

  onAdd(map) {
    this.canvas = L.DomUtil.create('canvas', 'vector-canvas flow-canvas');
    // Above the choropleth canvas, below Leaflet's marker and popup panes.
    const base = map.getContainer().querySelector('.vector-canvas:not(.flow-canvas)');
    base ? base.after(this.canvas) : map.getContainer().prepend(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this._pause = () => {
      this.moving = true;
      this.clear();
    };
    this._resume = () => {
      this.moving = false;
      this.reset();
    };
    this._visibility = () => (document.hidden ? this.stop() : this.start());
    map.on('movestart zoomstart', this._pause);
    map.on('moveend zoomend resize', this._resume);
    document.addEventListener('visibilitychange', this._visibility);
    this.reset();
  },

  onRemove(map) {
    map.off('movestart zoomstart', this._pause);
    map.off('moveend zoomend resize', this._resume);
    document.removeEventListener('visibilitychange', this._visibility);
    this.stop();
    this.canvas.remove();
  },

  /** New wind field (grid snapshot from /api/grid) at the given level ('10m' | '850hPa'). */
  setField(grid, level) {
    this.sampler = grid ? windSampler(grid, level) : null;
    if (this._map && !this.moving) this.buildVelocity();
  },

  clear() {
    this.stop();
    this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  },

  reset() {
    const map = this._map;
    if (!map) return;
    const size = map.getSize();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = size.x * dpr;
    this.canvas.height = size.y * dpr;
    this.canvas.style.width = `${size.x}px`;
    this.canvas.style.height = `${size.y}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.size = size;
    const ink = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim() || '#222';
    this.color = ink;
    this.buildVelocity();
    const n = Math.min(4000, Math.round((size.x * size.y) / 380));
    this.particles = Array.from({ length: n }, () => this.spawn({}, true));
    if (reduceMotion()) {
      // No animation: draw one set of short static streaks instead.
      this.stop();
      this.ctx.clearRect(0, 0, size.x, size.y);
      for (let i = 0; i < 25; i++) this.step(false);
      return;
    }
    this.start();
  },

  // Velocity in px/frame on a CELL-spaced screen grid; NaN where there is no wind data.
  buildVelocity() {
    const map = this._map;
    const size = map.getSize();
    const cols = Math.ceil(size.x / CELL) + 1;
    const rows = Math.ceil(size.y / CELL) + 1;
    const vx = new Float32Array(cols * rows).fill(NaN);
    const vy = new Float32Array(cols * rows).fill(NaN);
    if (this.sampler) {
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const ll = map.containerPointToLatLng([c * CELL, r * CELL]);
          const w = this.sampler(ll.lat, ll.lng);
          if (!w) continue;
          // Web Mercator is conformal, so km/h maps to the same px scale on both axes.
          vx[r * cols + c] = w[0] * SPEED;
          vy[r * cols + c] = -w[1] * SPEED;
        }
      }
    }
    this.field = { cols, rows, vx, vy };
  },

  velocity(x, y) {
    const { cols, rows, vx, vy } = this.field;
    const fc = x / CELL;
    const fr = y / CELL;
    const c0 = Math.floor(fc);
    const r0 = Math.floor(fr);
    if (c0 < 0 || r0 < 0 || c0 >= cols - 1 || r0 >= rows - 1) return null;
    const dc = fc - c0;
    const dr = fr - r0;
    const k = r0 * cols + c0;
    const a = vx[k];
    const b = vx[k + 1];
    const c = vx[k + cols];
    const d = vx[k + cols + 1];
    if (Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(c) || Number.isNaN(d)) return null;
    const u = a * (1 - dc) * (1 - dr) + b * dc * (1 - dr) + c * (1 - dc) * dr + d * dc * dr;
    const v = vy[k] * (1 - dc) * (1 - dr) + vy[k + 1] * dc * (1 - dr) + vy[k + cols] * (1 - dc) * dr + vy[k + cols + 1] * dc * dr;
    return [u, v];
  },

  spawn(p, randomAge = false) {
    p.x = Math.random() * this.size.x;
    p.y = Math.random() * this.size.y;
    p.age = randomAge ? Math.floor(Math.random() * MAX_AGE) : 0;
    return p;
  },

  start() {
    if (this._raf || this.moving || document.hidden || reduceMotion() || !this._map) return;
    const loop = () => {
      this.step(true);
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  },

  stop() {
    cancelAnimationFrame(this._raf);
    this._raf = null;
  },

  step(fade) {
    const ctx = this.ctx;
    const { x: w, y: h } = this.size;
    if (fade) {
      // Fade the existing trails rather than clearing them.
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = `rgba(0,0,0,${FADE})`;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
    }
    // Segments bucketed by speed, so faster air draws stronger in a few strokes.
    const buckets = [[], [], [], []];
    for (const p of this.particles) {
      const vel = p.age++ < MAX_AGE ? this.velocity(p.x, p.y) : null;
      if (!vel) {
        this.spawn(p);
        continue;
      }
      const nx = p.x + vel[0];
      const ny = p.y + vel[1];
      const sp = Math.hypot(vel[0], vel[1]) / SPEED; // km/h
      buckets[sp < 8 ? 0 : sp < 16 ? 1 : sp < 28 ? 2 : 3].push(p.x, p.y, nx, ny);
      p.x = nx;
      p.y = ny;
    }
    ctx.strokeStyle = this.color;
    ctx.lineWidth = 1;
    ctx.lineCap = 'round';
    buckets.forEach((segs, k) => {
      if (!segs.length) return;
      ctx.globalAlpha = [0.16, 0.28, 0.42, 0.58][k];
      ctx.beginPath();
      for (let i = 0; i < segs.length; i += 4) {
        ctx.moveTo(segs[i], segs[i + 1]);
        ctx.lineTo(segs[i + 2], segs[i + 3]);
      }
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
  },
});
