// Space-time interpolation over the gridded Open-Meteo weather forecast.
import { bilinear, windToUV, uvToWind } from '../lib/geo.js';
import { dailySummary } from './fireDanger.js';

export class WeatherField {
  /**
   * @param grid   result of gridNodes()
   * @param times  hourly ISO timestamps
   * @param series per-node hourly series, aligned with grid.nodes
   */
  constructor(grid, times, series) {
    this.grid = grid;
    this.times = times;
    this.series = series;
    this.t0 = times.length ? Date.parse(times[0]) : 0;
    this.cols = grid.lons.length;
    // Pre-compute wind components so interpolation does not wrap around 0°/360°.
    this.uv = {};
    for (const level of ['10m', '850hPa']) {
      this.uv[level] = series.map((s) => {
        const sp = s[`wind_speed_${level}`] ?? [];
        const dir = s[`wind_direction_${level}`] ?? [];
        return sp.map((v, k) => (v == null || dir[k] == null ? null : windToUV(v, dir[k])));
      });
    }
  }

  get ready() {
    return this.times.length > 0 && this.series.length > 0;
  }

  /** Index of a node that has data (ocean nodes may be empty). */
  get sampleNode() {
    this._sampleNode ??= Math.max(0, this.series.findIndex((s) => s.temperature_2m?.length));
    return this._sampleNode;
  }

  /** Fractional hour index for a Date, clamped to the available range. */
  hourAt(date) {
    const h = (date.getTime() - this.t0) / 3600000;
    return Math.min(Math.max(h, 0), this.times.length - 1);
  }

  node(i, j) {
    return i * this.cols + j;
  }

  /** Interpolated scalar variable at a position and time (linear in time). */
  sample(variable, lat, lon, date) {
    const h = this.hourAt(date);
    const h0 = Math.floor(h);
    const h1 = Math.min(h0 + 1, this.times.length - 1);
    const f = h - h0;
    const at = (hh) => bilinear(this.grid, lat, lon, (i, j) => this.series[this.node(i, j)]?.[variable]?.[hh]);
    const a = at(h0);
    const b = at(h1);
    if (a == null) return b;
    if (b == null) return a;
    return a + (b - a) * f;
  }

  /** Wind vector (km/h) where the air is moving TO, as {u, v, speed, dirFrom}. */
  wind(lat, lon, date, level = '10m') {
    const h = Math.round(this.hourAt(date));
    const comp = (c) => bilinear(this.grid, lat, lon, (i, j) => this.uv[level][this.node(i, j)]?.[h]?.[c]);
    const u = comp('u');
    const v = comp('v');
    if (u == null || v == null) return null;
    return { u, v, ...uvToWind(u, v) };
  }

  /** Mean wind vector over [start, start + hours). */
  meanWind(lat, lon, start, hours, level = '10m') {
    let u = 0;
    let v = 0;
    let n = 0;
    for (let k = 0; k < hours; k++) {
      const w = this.wind(lat, lon, new Date(start.getTime() + k * 3600000), level);
      if (!w) continue;
      u += w.u;
      v += w.v;
      n++;
    }
    if (!n) return null;
    return { u: u / n, v: v / n, ...uvToWind(u / n, v / n) };
  }

  /** Daily weather summary for a grid node, for the 24h starting at `dayStart`. */
  nodeDaily(nodeIdx, dayStart) {
    const idx = Math.round((dayStart.getTime() - this.t0) / 3600000);
    if (idx < 0 || idx >= this.times.length) return null;
    return dailySummary(this.series[nodeIdx], idx, 24);
  }

  /** Consecutive dry days (< 1 mm) at a node ending at `dayStart`, from the available history. */
  nodeDryDays(nodeIdx, dayStart) {
    const end = Math.round((dayStart.getTime() - this.t0) / 3600000);
    const pr = this.series[nodeIdx]?.precipitation ?? [];
    let days = 0;
    for (let d = end - 24; d >= 0; d -= 24) {
      const sum = pr.slice(d, d + 24).reduce((a, b) => a + (b ?? 0), 0);
      if (sum >= 1) return { days, complete: true };
      days++;
    }
    return { days, complete: false };
  }
}
