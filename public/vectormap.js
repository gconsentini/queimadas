/* global L */
// Vector choropleth drawn on one canvas under Leaflet's panes: Latin American
// countries, Brazilian municipalities and state borders, state labels and the
// call-out boxes for small states. No basemap tiles.

const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const unmerc = (y) => (Math.atan(Math.sinh(y)) * 180) / Math.PI;
// Geometry is kept as [lon, Y] with Y = mercY in degrees, so both axes share one
// scale and a single canvas transform places a cached Path2D on screen.
const DEG = 180 / Math.PI;
const toY = (lat) => merc(lat) * DEG;

// Small states that get a call-out box east of the coast when the whole country is in view.
const CALLOUTS = ['RN', 'PB', 'PE', 'AL', 'SE', null, 'ES', 'RJ'];

// Vertices whose Douglas-Peucker deviation is under this many screen pixels are skipped.
const TOLERANCE_PX = 0.4;
const pxPerDeg = (zoom) => (256 * 2 ** zoom) / 360;

/**
 * Douglas-Peucker significance of every vertex of a closed ring: the deviation
 * at which it stops being needed. Five anchors keep tiny rings from collapsing.
 */
function significance(xy) {
  const n = xy.length / 2;
  const sig = new Float32Array(n);
  const q = Math.max(1, Math.floor((n - 1) / 4));
  const stack = [];
  for (let a = 0; a < n - 1; a += q) {
    const b = Math.min(a + q, n - 1);
    sig[a] = Infinity;
    sig[b] = Infinity;
    stack.push(a, b, Infinity);
  }
  while (stack.length) {
    const cap = stack.pop();
    const b = stack.pop();
    const a = stack.pop();
    if (b - a < 2) continue;
    const ax = xy[2 * a];
    const ay = xy[2 * a + 1];
    const dx = xy[2 * b] - ax;
    const dy = xy[2 * b + 1] - ay;
    const len = Math.hypot(dx, dy) || 1;
    let best = -1;
    let at = a + 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((xy[2 * i] - ax) * dy - (xy[2 * i + 1] - ay) * dx) / len;
      if (d > best) {
        best = d;
        at = i;
      }
    }
    // Never more significant than the vertex that split its span, so any tolerance keeps a valid DP subset.
    sig[at] = Math.min(best, cap);
    stack.push(a, at, sig[at], at, b, sig[at]);
  }
  return sig;
}

/** Unpacks the delta-encoded rings of public/geo/mapa.json into {xy, sig} rings. */
export function decodeGeo(raw) {
  const feature = (f) => {
    let best = null;
    const bbox = [Infinity, Infinity, -Infinity, -Infinity];
    const polys = f.polys.map((p) =>
      p.map((packed, k) => {
        const xy = new Float32Array(packed.length);
        let x = 0;
        let y = 0;
        for (let i = 0; i < packed.length; i += 2) {
          x += packed[i];
          y += packed[i + 1];
          xy[i] = x / 1000;
          xy[i + 1] = toY(y / 1000);
          if (k === 0) {
            bbox[0] = Math.min(bbox[0], xy[i]);
            bbox[1] = Math.min(bbox[1], xy[i + 1]);
            bbox[2] = Math.max(bbox[2], xy[i]);
            bbox[3] = Math.max(bbox[3], xy[i + 1]);
          }
        }
        if (k === 0 && (!best || xy.length > best.length)) best = xy;
        return { xy, sig: significance(xy) };
      }),
    );
    let label = f.label;
    if (!label) {
      let sx = 0;
      let sy = 0;
      for (let i = 0; i < best.length; i += 2) {
        sx += best[i];
        sy += best[i + 1];
      }
      label = [unmerc(sy / (best.length / 2) / DEG), sx / (best.length / 2)];
    }
    return { ...f, polys, bbox, label };
  };
  return {
    countries: raw.countries.map(feature),
    states: raw.states.map(feature),
    municipalities: raw.municipalities.map(feature),
  };
}

function inRing(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i];
    const yi = ring[i + 1];
    const xj = ring[j];
    const yj = ring[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function contains(f, x, y) {
  if (x < f.bbox[0] || x > f.bbox[2] || y < f.bbox[1] || y > f.bbox[3]) return false;
  // Even-odd over all rings handles holes.
  let inside = false;
  for (const p of f.polys) for (const r of p) if (inRing(r.xy, x, y)) inside = !inside;
  return inside;
}

/** Appends the features' rings to a Path2D, skipping vertices below the tolerance (in degrees). */
function tracePath(path, features, tol) {
  for (const f of features) {
    for (const p of f.polys) {
      for (const { xy, sig } of p) {
        path.moveTo(xy[0], xy[1]);
        for (let i = 1, n = sig.length; i < n; i++) if (sig[i] >= tol) path.lineTo(xy[2 * i], xy[2 * i + 1]);
        path.closePath();
      }
    }
  }
  return path;
}

const unionBox = (fs) => fs.reduce((b, f) => [Math.min(b[0], f.bbox[0]), Math.min(b[1], f.bbox[1]), Math.max(b[2], f.bbox[2]), Math.max(b[3], f.bbox[3])], [Infinity, Infinity, -Infinity, -Infinity]);

// Coarse spatial index for hit testing: features listed under every 1° cell their bbox touches.
function gridIndex(features) {
  const cells = new Map();
  for (const f of features) {
    for (let gx = Math.floor(f.bbox[0]); gx <= Math.floor(f.bbox[2]); gx++) {
      for (let gy = Math.floor(f.bbox[1]); gy <= Math.floor(f.bbox[3]); gy++) {
        const k = gx * 1000 + gy;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(f);
      }
    }
  }
  return (x, y) => cells.get(Math.floor(x) * 1000 + Math.floor(y)) ?? [];
}

export const VectorMap = L.Layer.extend({
  initialize(geo, { onHover } = {}) {
    this.geo = geo;
    this.onHover = onHover;
    this.view = {};
    this.hover = null;
    this.stateByCode = new Map(geo.states.map((s) => [s.code, s]));
    this.brazil = geo.countries.find((f) => f.key === 'Brasil');
    this.others = geo.countries.filter((f) => f.key !== 'Brasil');
    // Municipalities grouped by state, so whole states can be culled off screen.
    const byState = new Map();
    for (const m of geo.municipalities) {
      const code = Math.floor(m.id / 100000);
      if (!byState.has(code)) byState.set(code, []);
      byState.get(code).push(m);
    }
    this.munGroups = [...byState].map(([code, list]) => ({ code, list, bbox: unionBox(list) }));
    this.munAt = gridIndex(geo.municipalities);
    this.countryAt = gridIndex(this.others);
    this.paths = null;
  },

  onAdd(map) {
    this.canvas = L.DomUtil.create('canvas', 'vector-canvas');
    map.getContainer().prepend(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this._schedule = () => {
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => {
        this._raf = null;
        this.draw();
      });
    };
    // Hit testing runs at most once per frame and not while dragging.
    this._onMove = (e) => {
      this._lastMove = e;
      if (this._hitRaf || map.dragging?.moving()) return;
      this._hitRaf = requestAnimationFrame(() => {
        this._hitRaf = null;
        this.hitTest(this._lastMove);
      });
    };
    this._onOut = () => {
      cancelAnimationFrame(this._hitRaf);
      this._hitRaf = null;
      this.setHover(null, null);
    };
    this._onScheme = () => {
      this._colors = null;
      if (this.paths) this.paths.fills = null;
      this._schedule();
    };
    this._scheme = window.matchMedia?.('(prefers-color-scheme: dark)');
    this._scheme?.addEventListener('change', this._onScheme);
    map.on('move zoom resize viewreset', this._schedule);
    map.on('mousemove', this._onMove);
    map.on('mouseout', this._onOut);
    this.draw();
  },

  onRemove(map) {
    map.off('move zoom resize viewreset', this._schedule);
    map.off('mousemove', this._onMove);
    map.off('mouseout', this._onOut);
    this._scheme?.removeEventListener('change', this._onScheme);
    this.canvas.remove();
    this.paths = null;
  },

  /**
   * view: {
   *   munColor(m) -> css color | null,         fill per municipality (null = plain land)
   *   raster: {canvas, bbox} | null,           field drawn over the other countries
   *   stateLabel(s) -> {value, dot} | null,    label under each state's abbreviation
   *   countryLabel(c) -> string | null,        value under each country's name
   *   globe: {value, dot} | null               box for "other countries"
   * }
   */
  /** Smooth translucent field (e.g. smoke) drawn over the whole map; cheap to swap every frame. */
  setOverlay(overlay) {
    this.overlay = overlay;
    this._schedule?.();
  },

  setView(view) {
    this.view = view;
    // New colours (or a theme switch): regroup the municipality fills.
    this._colors = null;
    if (this.paths) this.paths.fills = null;
    this._schedule?.();
  },

  // Linear transform from [lon, Y] to container pixels (same scale on both axes).
  transform() {
    const p0 = this._map.latLngToContainerPoint([0, 0]);
    const p1 = this._map.latLngToContainerPoint([45, 90]);
    return { ax: (p1.x - p0.x) / 90, bx: p0.x, ay: (p1.y - p0.y) / toY(45), by: p0.y };
  },

  colors() {
    if (this._colors) return this._colors;
    const s = getComputedStyle(document.documentElement);
    const v = (n) => s.getPropertyValue(n).trim();
    this._colors = { land: v('--land'), line: v('--geo-line'), ink: v('--ink'), ink2: v('--ink-2'), ink3: v('--ink-3'), bg: v('--bg'), surface: v('--surface'), border: v('--border') };
    return this._colors;
  },

  /**
   * Path2D cache for one level of detail (whole zoom levels). Built lazily and
   * dropped when the level changes, so only one level is held in memory. From
   * zoom 8 the source data (0.001° steps) is already below the tolerance.
   */
  pathsFor(zoom) {
    const lod = Math.min(8, Math.max(0, Math.floor(zoom)));
    if (this.paths?.lod !== lod) this.paths = { lod, tol: TOLERANCE_PX / pxPerDeg(lod) };
    const P = this.paths;
    if (!P.others) {
      P.others = tracePath(new Path2D(), this.others, P.tol);
      P.states = tracePath(new Path2D(), this.geo.states, P.tol);
    }
    if (!P.fills) {
      const land = this.colors().land;
      P.fills = this.munGroups.map((g) => {
        const byColor = new Map();
        for (const m of g.list) {
          const col = this.view.munColor?.(m) ?? land;
          if (!byColor.has(col)) byColor.set(col, new Path2D());
          tracePath(byColor.get(col), [m], P.tol);
        }
        return { bbox: g.bbox, byColor };
      });
    }
    return P;
  },

  // Municipal borders per state, only needed when zoomed in.
  bordersFor(P) {
    if (!P.borders) P.borders = this.munGroups.map((g) => tracePath(new Path2D(), g.list, P.tol));
    return P.borders;
  },

  draw() {
    const map = this._map;
    if (!map) return;
    const size = map.getSize();
    const dpr = window.devicePixelRatio || 1;
    if (this.canvas.width !== size.x * dpr || this.canvas.height !== size.y * dpr) {
      this.canvas.width = size.x * dpr;
      this.canvas.height = size.y * dpr;
      this.canvas.style.width = `${size.x}px`;
      this.canvas.style.height = `${size.y}px`;
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);
    const t = this.transform();
    const c = this.colors();
    const zoom = map.getZoom();
    const P = this.pathsFor(zoom);
    const visible = (b) => !(b[2] * t.ax + t.bx < -20 || b[0] * t.ax + t.bx > size.x + 20 || b[1] * t.ay + t.by < -20 || b[3] * t.ay + t.by > size.y + 20);
    // Draws cached paths in geographic units; line widths are given in screen pixels.
    const geo = () => ctx.setTransform(dpr * t.ax, 0, 0, dpr * t.ay, dpr * t.bx, dpr * t.by);
    const screen = () => ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const px = (w) => w / t.ax;
    ctx.lineJoin = 'round';

    // Other countries: plain land, optionally with the field raster clipped to them.
    geo();
    ctx.fillStyle = c.land;
    ctx.fill(P.others, 'evenodd');
    const r = this.view.raster;
    if (r) {
      ctx.save();
      ctx.clip(P.others, 'evenodd');
      screen();
      ctx.imageSmoothingEnabled = false;
      const x0 = r.bbox.west * t.ax + t.bx;
      const x1 = r.bbox.east * t.ax + t.bx;
      const y0 = toY(r.bbox.north) * t.ay + t.by;
      const y1 = toY(r.bbox.south) * t.ay + t.by;
      ctx.drawImage(r.canvas, x0, y0, x1 - x0, y1 - y0);
      ctx.restore();
      geo();
    }
    ctx.strokeStyle = c.line;
    ctx.lineWidth = px(1);
    ctx.stroke(P.others);

    // Brazilian municipalities, one path per state and colour. Stroking with the
    // fill colour hides the hairline seams between neighbours.
    ctx.lineWidth = px(0.7);
    P.fills.forEach((g) => {
      if (!visible(g.bbox)) return;
      for (const [col, path] of g.byColor) {
        ctx.fillStyle = col;
        ctx.strokeStyle = col;
        ctx.fill(path, 'evenodd');
        ctx.stroke(path);
      }
    });
    if (zoom >= 5) {
      const borders = this.bordersFor(P);
      ctx.globalAlpha = Math.min(0.5, (zoom - 4.5) * 0.25);
      ctx.strokeStyle = c.line;
      ctx.lineWidth = px(0.5);
      this.munGroups.forEach((g, i) => visible(g.bbox) && ctx.stroke(borders[i]));
      ctx.globalAlpha = 1;
    }

    if (this.overlay) {
      const o = this.overlay;
      screen();
      ctx.imageSmoothingEnabled = true;
      const x0 = o.bbox.west * t.ax + t.bx;
      const x1 = o.bbox.east * t.ax + t.bx;
      const y0 = toY(o.bbox.north) * t.ay + t.by;
      const y1 = toY(o.bbox.south) * t.ay + t.by;
      ctx.drawImage(o.canvas, x0, y0, x1 - x0, y1 - y0);
      geo();
    }

    // State borders.
    ctx.strokeStyle = c.line;
    ctx.lineWidth = px(zoom >= 5 ? 1.6 : 1.2);
    ctx.stroke(P.states);

    // Hover outlines.
    if (this.hover) {
      const h = this.hover;
      const outline = (f, w) => {
        ctx.strokeStyle = c.ink;
        ctx.lineWidth = px(w);
        ctx.stroke(tracePath(new Path2D(), [f], P.tol));
      };
      if (h.kind === 'municipality') {
        const st = this.stateByCode.get(Math.floor(h.f.id / 100000));
        if (st) outline(st, 1.2);
        outline(h.f, 2);
      } else outline(h.f, 1.6);
    }

    screen();
    this.drawLabels(ctx, t, c, zoom, size);
  },

  drawLabels(ctx, t, c, zoom, size) {
    const pt = ([lat, lon]) => [lon * t.ax + t.bx, toY(lat) * t.ay + t.by];
    const onScreen = ([x, y]) => x > -40 && y > -20 && x < size.x + 40 && y < size.y + 20;
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const halo = (text, x, y, font, color, align = 'center') => {
      ctx.font = font;
      ctx.textAlign = align;
      ctx.strokeStyle = c.bg;
      ctx.lineWidth = 3;
      ctx.globalAlpha = 0.85;
      ctx.strokeText(text, x, y);
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
    };
    const valueLine = (lbl, x, y) => {
      if (!lbl) return;
      ctx.font = '500 11px Geist, system-ui, sans-serif';
      const w = ctx.measureText(lbl.value).width + (lbl.dot ? 12 : 0);
      let sx = x - w / 2;
      if (lbl.dot) {
        ctx.fillStyle = c.bg;
        ctx.fillRect(sx - 1, y - 5, 10, 10);
        ctx.fillStyle = lbl.dot;
        ctx.fillRect(sx, y - 4, 8, 8);
        sx += 12;
      }
      halo(lbl.value, sx, y, '500 11px Geist, system-ui, sans-serif', c.ink, 'left');
    };

    // Countries other than Brazil.
    if (zoom >= 3) {
      for (const f of this.geo.countries) {
        if (f.key === 'Brasil') continue;
        const [x, y] = pt(f.label);
        const width = (f.bbox[2] - f.bbox[0]) * t.ax;
        if (width < 55 || !onScreen([x, y])) continue;
        halo(f.name.toUpperCase(), x, y - 7, '600 10px Geist, system-ui, sans-serif', c.ink3);
        const v = this.view.countryLabel?.(f);
        if (v) halo(v, x, y + 7, '500 11px Geist, system-ui, sans-serif', c.ink2);
      }
    }

    if (zoom < 3.6) return;
    const callouts = zoom < 5.6;
    const boxes = [];
    for (const s of this.geo.states) {
      const [x, y] = pt(s.label);
      const lbl = this.view.stateLabel?.(s);
      if (callouts && CALLOUTS.includes(s.uf)) {
        boxes.push({ s, x, y, lbl });
        continue;
      }
      if (!onScreen([x, y])) continue;
      halo(s.uf, x, y - 7, '700 12px Geist, system-ui, sans-serif', c.ink);
      valueLine(lbl, x, y + 8);
    }
    if (!callouts) return;

    // Call-out column in the Atlantic, east of the north-east coast.
    const colX = -33.4 * t.ax + t.bx + 18;
    const order = CALLOUTS.map((uf) => (uf ? boxes.find((b) => b.s.uf === uf) : null));
    const h = 22;
    let y = null;
    const placed = [];
    for (const b of order) {
      if (!b) {
        y = y == null ? null : y + 14;
        continue;
      }
      y = Math.max(b.y, y == null ? -Infinity : y + h + 5);
      placed.push({ ...b, by: y });
    }
    const globe = this.view.globe;
    if (globe && placed.length) placed.push({ globe, by: placed.at(-1).by + h + 22 });
    for (const b of placed) {
      const w = 78;
      const bx = colX;
      const top = b.by - h / 2;
      if (b.s) {
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(bx - 14, b.by);
        ctx.lineTo(bx, b.by);
        ctx.strokeStyle = c.ink3;
        ctx.lineWidth = 0.8;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(b.x, b.y, 2, 0, Math.PI * 2);
        ctx.fillStyle = c.ink2;
        ctx.fill();
      }
      const fill = b.s ? b.lbl?.dot : b.globe.dot;
      ctx.beginPath();
      ctx.roundRect(bx, top, w, h, 4);
      ctx.fillStyle = fill ?? c.surface;
      ctx.fill();
      ctx.strokeStyle = c.border;
      ctx.lineWidth = 1;
      ctx.stroke();
      const ink = !fill ? c.ink : isDark(fill) ? '#fff' : '#1a1717';
      ctx.font = '700 11px Geist, system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = ink;
      ctx.fillText(b.s ? b.s.uf : '🌐', bx + 8, b.by + 0.5);
      ctx.font = '500 11px Geist, system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText((b.s ? b.lbl?.value : b.globe.value) ?? '–', bx + w - 8, b.by + 0.5);
    }
  },

  hitTest(e) {
    const t = this.transform();
    const x = (e.containerPoint.x - t.bx) / t.ax;
    const y = (e.containerPoint.y - t.by) / t.ay;
    let hit = null;
    if (this.brazil && contains(this.brazil, x, y)) {
      const m = this.munAt(x, y).find((f) => contains(f, x, y));
      if (m) hit = { kind: 'municipality', f: m };
    }
    if (!hit) {
      const f = this.countryAt(x, y).find((g) => contains(g, x, y));
      if (f) hit = { kind: 'country', f };
    }
    this.setHover(hit, e.originalEvent);
  },

  setHover(hit, evt) {
    const changed = hit?.f !== this.hover?.f;
    this.hover = hit;
    if (changed) this._schedule();
    this.onHover?.(hit, evt);
  },
});

function isDark(color) {
  const m = color.match(/^#(..)(..)(..)$/);
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5;
}
