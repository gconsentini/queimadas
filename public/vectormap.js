/* global L */
// Vector choropleth drawn on one canvas under Leaflet's panes: Latin American
// countries, Brazilian municipalities and state borders, state labels and the
// call-out boxes for small states. No basemap tiles.

const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const unmerc = (y) => (Math.atan(Math.sinh(y)) * 180) / Math.PI;

// Small states that get a call-out box east of the coast when the whole country is in view.
const CALLOUTS = ['RN', 'PB', 'PE', 'AL', 'SE', null, 'ES', 'RJ'];

/** Unpacks the delta-encoded rings of public/geo/mapa.json into [lon, mercY] arrays. */
export function decodeGeo(raw) {
  const feature = (f) => {
    let best = null;
    const bbox = [Infinity, Infinity, -Infinity, -Infinity];
    const polys = f.polys.map((p) =>
      p.map((packed, k) => {
        const ring = new Float64Array(packed.length);
        let x = 0;
        let y = 0;
        for (let i = 0; i < packed.length; i += 2) {
          x += packed[i];
          y += packed[i + 1];
          ring[i] = x / 1000;
          ring[i + 1] = merc(y / 1000);
          if (k === 0) {
            bbox[0] = Math.min(bbox[0], ring[i]);
            bbox[1] = Math.min(bbox[1], ring[i + 1]);
            bbox[2] = Math.max(bbox[2], ring[i]);
            bbox[3] = Math.max(bbox[3], ring[i + 1]);
          }
        }
        if (k === 0 && (!best || ring.length > best.length)) best = ring;
        return ring;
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
      label = [unmerc(sy / (best.length / 2)), sx / (best.length / 2)];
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
  for (const p of f.polys) for (const r of p) if (inRing(r, x, y)) inside = !inside;
  return inside;
}

export const VectorMap = L.Layer.extend({
  initialize(geo, { onHover } = {}) {
    this.geo = geo;
    this.onHover = onHover;
    this.view = {};
    this.hover = null;
    this.stateByCode = new Map(geo.states.map((s) => [s.code, s]));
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
    this._onMove = (e) => this.hitTest(e);
    this._onOut = () => this.setHover(null, null);
    map.on('move zoom resize viewreset', this._schedule);
    map.on('mousemove', this._onMove);
    map.on('mouseout', this._onOut);
    this.draw();
  },

  onRemove(map) {
    map.off('move zoom resize viewreset', this._schedule);
    map.off('mousemove', this._onMove);
    map.off('mouseout', this._onOut);
    this.canvas.remove();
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
  setView(view) {
    this.view = view;
    this._schedule?.();
  },

  // Linear transform from [lon, mercY] to container pixels.
  transform() {
    const p0 = this._map.latLngToContainerPoint([0, 0]);
    const p1 = this._map.latLngToContainerPoint([45, 90]);
    return { ax: (p1.x - p0.x) / 90, bx: p0.x, ay: (p1.y - p0.y) / merc(45), by: p0.y };
  },

  colors() {
    const s = getComputedStyle(document.documentElement);
    const v = (n) => s.getPropertyValue(n).trim();
    return { land: v('--land'), line: v('--geo-line'), ink: v('--ink'), ink2: v('--ink-2'), ink3: v('--ink-3'), bg: v('--bg'), surface: v('--surface'), border: v('--border') };
  },

  tracePolys(ctx, f, t, view) {
    if (f.bbox[2] * t.ax + t.bx < view[0] || f.bbox[0] * t.ax + t.bx > view[2] || f.bbox[1] * t.ay + t.by < view[1] || f.bbox[3] * t.ay + t.by > view[3]) return;
    for (const p of f.polys) {
      for (const r of p) {
        let lx = r[0] * t.ax + t.bx;
        let ly = r[1] * t.ay + t.by;
        ctx.moveTo(lx, ly);
        const n = r.length;
        for (let i = 2; i < n; i += 2) {
          const x = r[i] * t.ax + t.bx;
          const y = r[i + 1] * t.ay + t.by;
          // Drop vertices closer than ~half a pixel to the previous one.
          if (i < n - 2 && Math.abs(x - lx) + Math.abs(y - ly) < 0.6) continue;
          ctx.lineTo(x, y);
          lx = x;
          ly = y;
        }
        ctx.closePath();
      }
    }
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
    const vb = [-20, -20, size.x + 20, size.y + 20];
    const zoom = map.getZoom();
    const { countries, states, municipalities } = this.geo;
    const others = countries.filter((f) => f.key !== 'Brasil');

    // Other countries: plain land, optionally with the field raster clipped to them.
    ctx.beginPath();
    for (const f of others) this.tracePolys(ctx, f, t, vb);
    ctx.fillStyle = c.land;
    ctx.fill('evenodd');
    const r = this.view.raster;
    if (r) {
      ctx.save();
      ctx.clip('evenodd');
      ctx.imageSmoothingEnabled = false;
      const x0 = r.bbox.west * t.ax + t.bx;
      const x1 = r.bbox.east * t.ax + t.bx;
      const y0 = merc(r.bbox.north) * t.ay + t.by;
      const y1 = merc(r.bbox.south) * t.ay + t.by;
      ctx.drawImage(r.canvas, x0, y0, x1 - x0, y1 - y0);
      ctx.restore();
    }
    ctx.strokeStyle = c.line;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Brazilian municipalities, batched by fill colour. Stroking with the fill
    // colour hides the hairline seams between neighbours.
    const byColor = new Map();
    for (const m of municipalities) {
      const col = this.view.munColor?.(m) ?? c.land;
      if (!byColor.has(col)) byColor.set(col, []);
      byColor.get(col).push(m);
    }
    ctx.lineWidth = 0.6;
    for (const [col, list] of byColor) {
      ctx.beginPath();
      for (const m of list) this.tracePolys(ctx, m, t, vb);
      ctx.fillStyle = col;
      ctx.strokeStyle = col;
      ctx.fill('evenodd');
      ctx.stroke();
    }
    if (zoom >= 5) {
      ctx.beginPath();
      for (const m of municipalities) this.tracePolys(ctx, m, t, vb);
      ctx.globalAlpha = Math.min(0.5, (zoom - 4.5) * 0.25);
      ctx.strokeStyle = c.line;
      ctx.lineWidth = 0.5;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // State borders.
    ctx.beginPath();
    for (const s of states) this.tracePolys(ctx, s, t, vb);
    ctx.strokeStyle = c.line;
    ctx.lineWidth = zoom >= 5 ? 1.6 : 1.2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Hover outlines.
    if (this.hover) {
      const h = this.hover;
      const outline = (f, w) => {
        ctx.beginPath();
        this.tracePolys(ctx, f, t, vb);
        ctx.strokeStyle = c.ink;
        ctx.lineWidth = w;
        ctx.stroke();
      };
      if (h.kind === 'municipality') {
        const st = this.stateByCode.get(Math.floor(h.f.id / 100000));
        if (st) outline(st, 1.2);
        outline(h.f, 2);
      } else outline(h.f, 1.6);
    }

    this.drawLabels(ctx, t, c, zoom, size);
  },

  drawLabels(ctx, t, c, zoom, size) {
    const pt = ([lat, lon]) => [lon * t.ax + t.bx, merc(lat) * t.ay + t.by];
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
    const brazil = this.geo.countries.find((f) => f.key === 'Brasil');
    if (brazil && contains(brazil, x, y)) {
      const m = this.geo.municipalities.find((f) => contains(f, x, y));
      if (m) hit = { kind: 'municipality', f: m };
    }
    if (!hit) {
      const f = this.geo.countries.find((g) => g.key !== 'Brasil' && contains(g, x, y));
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
