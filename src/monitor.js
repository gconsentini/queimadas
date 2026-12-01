// Orchestrates data refreshes, model runs and alert evaluation.
import { config, cities, aqiLevel, regions } from './config.js';
import { loadHotspots, REFERENCE_SATELLITE } from './sources/inpe.js';
import { loadFirmsHotspots } from './sources/firms.js';
import { fetchWeather, fetchAirQuality, hourIndex, landMask } from './sources/openmeteo.js';
import { loadCache, saveCache } from './lib/diskcache.js';
import { gridNodes, haversineKm, bilinear, inBbox } from './lib/geo.js';
import { WeatherField } from './models/field.js';
import { dedupeDaily, clusterHotspots } from './models/clusters.js';
import { forecastSpread } from './models/spread.js';
import { forecastIgnition } from './models/ignition.js';
import { forecastSmoke } from './models/smoke.js';
import { fireDanger, dailySummary, angstrom } from './models/fireDanger.js';
import { evaluateLocation } from './alerts/engine.js';

const H = 3600000;

export class Monitor {
  constructor({ db, alerts }) {
    this.db = db;
    this.alerts = alerts;
    this.grid = gridNodes(config.bbox, config.gridStep);
    this.hotspots = [];
    this.field = new WeatherField(this.grid, [], []);
    this.airGrid = { times: [], series: [] };
    this.airPoints = new Map(); // location id -> { times, us_aqi, pm2_5, ... }
    this.clusters = [];
    this.ignition = null;
    this.smoke = null;
    this.updated = {};
    this.errors = {};
    this.timers = [];
  }

  locations() {
    const wps = this.db.prepare('SELECT * FROM watchpoints').all().map((w) => ({ ...w, id: `wp-${w.id}`, watchpoint: true }));
    return [...cities.map((c) => ({ ...c, threshold: config.alerts.aqiThreshold })), ...wps];
  }

  async step(name, fn) {
    const t = Date.now();
    try {
      await fn();
      this.updated[name] = new Date().toISOString();
      delete this.errors[name];
      console.log(`[monitor] ${name} ok in ${((Date.now() - t) / 1000).toFixed(1)}s`);
    } catch (err) {
      this.errors[name] = err.message;
      console.error(`[monitor] ${name} failed:`, err.message);
    }
  }

  refreshFires() {
    return this.step('fires', async () => {
      const [inpe, firms] = await Promise.all([loadHotspots(), loadFirmsHotspots()]);
      this.hotspots = inpe.concat(firms);
    });
  }

  /** Fetches a gridded series for land nodes only (ocean nodes get empty series), with a disk cache. */
  async fetchGrid(name, fetcher, maxAgeMin, force) {
    const cacheKey = `${name}-${config.domain}-${config.gridStep}`;
    const cached = !force && loadCache(cacheKey, maxAgeMin);
    if (cached) return cached;
    this.land ??= await landMask(this.grid, config.bbox);
    const idx = this.grid.nodes.map((_, k) => k).filter((k) => this.land[k]);
    const { times, series } = await fetcher(idx.map((k) => this.grid.nodes[k]));
    const full = this.grid.nodes.map(() => ({}));
    idx.forEach((k, n) => (full[k] = series[n]));
    const out = { times, series: full };
    saveCache(cacheKey, out);
    return out;
  }

  refreshWeather(force = false) {
    return this.step('weather', async () => {
      const { times, series } = await this.fetchGrid('weather', fetchWeather, config.refresh.weatherMin, force);
      this.field = new WeatherField(this.grid, times, series);
    });
  }

  refreshAirGrid(force = false) {
    return this.step('airGrid', async () => {
      this.airGrid = await this.fetchGrid('air', fetchAirQuality, config.refresh.weatherMin, force);
    });
  }

  refreshAirPoints() {
    return this.step('airPoints', async () => {
      const locs = this.locations();
      const { times, series } = await fetchAirQuality(locs);
      this.airPoints = new Map(locs.map((l, i) => [l.id, { times, ...series[i] }]));
      const ins = this.db.prepare('INSERT OR REPLACE INTO readings (location_id, time, us_aqi, pm2_5) VALUES (?, ?, ?, ?)');
      const idx = hourIndex(times);
      for (const [id, s] of this.airPoints) if (idx >= 0) ins.run(id, times[idx], s.us_aqi[idx], s.pm2_5[idx]);
      this.db.prepare("DELETE FROM readings WHERE time < datetime('now', '-30 days')").run();
    });
  }

  runModels() {
    return this.step('models', async () => {
      if (!this.field.ready) throw new Error('weather not loaded yet');
      const now = new Date();
      const deduped = dedupeDaily(this.hotspots);
      const recent = deduped.filter((h) => now - Date.parse(h.time) <= 24 * H);
      // Clusters keep every detection so FRP per overpass can be computed.
      const recentRaw = this.hotspots.filter((h) => now - Date.parse(h.time) <= 24 * H);
      this.clusters = forecastSpread(clusterHotspots(recentRaw), this.field, now);
      this.recentCount = recent.length;
      this.ignition = forecastIgnition(deduped, this.field, now);
      this.smoke = forecastSmoke(this.clusters, this.field, this.locations(), now);
    });
  }

  evaluateAlerts() {
    return this.step('alerts', async () => {
      const now = new Date();
      const smokeById = new Map((this.smoke?.points ?? []).map((p) => [p.id, p.series]));
      const conditions = this.locations().flatMap((loc) =>
        evaluateLocation(loc, this.airPoints.get(loc.id), now, smokeById.get(loc.id) ?? [], this.clusters),
      );
      this.alerts.sync(conditions, now);
    });
  }

  async refreshAll() {
    await Promise.all([this.refreshFires(), this.refreshWeather()]);
    await this.refreshAirPoints();
    await this.runModels();
    await this.evaluateAlerts();
    await this.refreshAirGrid(); // map layer only, so it goes last
  }

  start() {
    const every = (min, fn) => this.timers.push(setInterval(fn, min * 60000));
    every(config.refresh.firesMin, async () => {
      await this.refreshFires();
      await this.runModels();
      await this.evaluateAlerts();
    });
    every(config.refresh.weatherMin, async () => {
      await this.refreshWeather(true);
      await this.refreshAirGrid(true);
    });
    every(config.refresh.airMin, async () => {
      await this.refreshAirPoints();
      await this.evaluateAlerts();
    });
    return this.refreshAll();
  }

  stop() {
    this.timers.forEach(clearInterval);
  }

  // ---------- read models for the API ----------

  status() {
    return {
      updated: this.updated,
      errors: this.errors,
      hotspots: this.hotspots.length,
      clusters: this.clusters.length,
      weatherHours: this.field.times.length,
      firms: Boolean(config.firmsKey),
      config: { domain: config.domain, bbox: config.bbox, regions, gridStep: config.gridStep, riskStep: config.riskStep, historyDays: config.fireHistoryDays },
    };
  }

  /**
   * Hotspots for the map. Repeated detections of the same pixel on the same day
   * (geostationary satellites see it every 10 min) are collapsed into the latest one.
   * `filter`: '' (all), 'country:<name>' or 'biome:<name>'.
   */
  fires({ hours = 24, filter = '' } = {}) {
    const now = Date.now();
    const [kind, value] = filter.includes(':') ? filter.split(/:(.*)/s) : [null, null];
    const match = (h) => !kind || (kind === 'country' ? h.country === value : kind === 'biome' ? h.biome === value : true);
    const recent = this.hotspots.filter((h) => now - Date.parse(h.time) <= hours * H && match(h)).sort((a, b) => b.time.localeCompare(a.time));
    const rows = dedupeDaily(recent).map((h) => [h.lat, h.lon, h.frp, +((now - Date.parse(h.time)) / H).toFixed(1), h.satellite, h.municipality, h.state, h.country, h.biome, h.fireRisk, h.daysNoRain]);
    return { columns: ['lat', 'lon', 'frp', 'ageHours', 'satellite', 'municipality', 'state', 'country', 'biome', 'fireRisk', 'daysNoRain'], rows };
  }

  stats() {
    const byDay = new Map();
    const byState = new Map();
    const byBiome = new Map();
    const byCountry = new Map();
    const now = Date.now();
    for (const h of this.hotspots) {
      const day = h.time.slice(0, 10);
      const d = byDay.get(day) ?? { day, detections: 0, reference: 0 };
      d.detections++;
      if (h.satellite === REFERENCE_SATELLITE) d.reference++;
      byDay.set(day, d);
      if (now - Date.parse(h.time) <= 24 * H) {
        byCountry.set(h.country, (byCountry.get(h.country) ?? 0) + 1);
        if (h.country === 'Brasil') byState.set(h.state, (byState.get(h.state) ?? 0) + 1);
        if (h.biome) byBiome.set(h.biome, (byBiome.get(h.biome) ?? 0) + 1);
      }
    }
    const sorted = (m) => [...m].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
    return {
      days: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
      last24h: { detections: [...byCountry.values()].reduce((a, b) => a + b, 0), uniqueHotspots: this.recentCount ?? 0, clusters: this.clusters.length },
      byCountry: sorted(byCountry),
      byState: sorted(byState),
      byBiome: sorted(byBiome),
      referenceSatellite: REFERENCE_SATELLITE,
    };
  }

  /**
   * Unique fires (one per pixel per day) in the last 24h and in the 24h before,
   * by Brazilian municipality (IBGE code), state (IBGE code prefix), country and biome.
   * Each entry is [last 24h, previous 24h, total FRP in MW over the last 24h].
   */
  areas() {
    const now = Date.now();
    const windows = [[], []];
    // Unique fires in Brazil for each of the last 7 rolling 24h windows (index 0 = last 24h).
    const history = Array.from({ length: 7 }, () => []);
    for (const h of this.hotspots) {
      const w = Math.floor((now - Date.parse(h.time)) / (24 * H));
      if (w === 0 || w === 1) windows[w].push(h);
      if (w >= 0 && w < 7 && h.country === 'Brasil') history[w].push(h);
    }
    // Drop windows older than the stored history, which would undercount.
    const oldest = this.hotspots.reduce((m, h) => Math.min(m, Date.parse(h.time)), now);
    const brazilDaily = history
      .filter((_, w) => now - (w + 1) * 24 * H >= oldest - 6 * H)
      .map((list) => dedupeDaily(list.sort((a, b) => b.time.localeCompare(a.time))).length);
    const out = { municipalities: {}, states: {}, countries: {}, biomes: {} };
    const add = (group, key, w, frp) => {
      const e = (out[group][key] ??= [0, 0, 0]);
      e[w]++;
      if (w === 0) e[2] += frp ?? 0;
    };
    windows.forEach((list, w) => {
      list.sort((a, b) => b.time.localeCompare(a.time));
      for (const h of dedupeDaily(list)) {
        add('countries', h.country, w, h.frp);
        if (h.biome) add('biomes', h.biome, w, h.frp);
        if (h.country !== 'Brasil' || !h.municipalityId) continue;
        add('municipalities', h.municipalityId, w, h.frp);
        add('states', String(h.municipalityId).slice(0, 2), w, h.frp);
      }
    });
    for (const group of Object.values(out)) for (const e of Object.values(group)) e[2] = Math.round(e[2]);
    return { updated: this.updated.fires ?? null, brazilDaily, ...out };
  }

  /**
   * CAMS surface PM2.5 on the coarse grid every 3 hours over the next 48h. CAMS
   * assimilates satellite aerosol data, so it carries the aged regional haze
   * that the plume model (fresh smoke from active fires) leaves out.
   */
  camsSmoke(now = new Date()) {
    const hours = [];
    for (let h = 0; h <= 48; h += 3) hours.push(h);
    const frames = hours.map((h) => {
      const k = hourIndex(this.airGrid.times, new Date(now.getTime() + h * H));
      return this.grid.nodes.map((_, n) => {
        const v = this.airGrid.series[n]?.pm2_5?.[k];
        return v == null ? null : Math.round(v * 10) / 10;
      });
    });
    return { lats: this.grid.lats, lons: this.grid.lons, step: this.grid.step, hours, frames };
  }

  /** Weather + air quality + fire danger on the coarse grid at `hours` from now. */
  gridSnapshot(hours = 0) {
    const t = new Date(Date.now() + hours * H);
    const wIdx = hourIndex(this.field.times, t);
    const aIdx = hourIndex(this.airGrid.times, t);
    const dayIdx = Math.max(0, wIdx - 12); // daily window centred on the hour
    return {
      time: t.toISOString(),
      step: config.gridStep,
      nodes: this.grid.nodes.map((n, k) => {
        const s = this.field.series[k] ?? {};
        const a = this.airGrid.series[k] ?? {};
        const daily = this.field.ready ? dailySummary(s, dayIdx, 24) : null;
        const dry = this.field.ready ? this.field.nodeDryDays(k, t).days : null;
        return {
          lat: n.lat,
          lon: n.lon,
          temp: s.temperature_2m?.[wIdx] ?? null,
          rh: s.relative_humidity_2m?.[wIdx] ?? null,
          precip: s.precipitation?.[wIdx] ?? null,
          windSpeed: s.wind_speed_10m?.[wIdx] ?? null,
          windDir: s.wind_direction_10m?.[wIdx] ?? null,
          wind850Speed: s.wind_speed_850hPa?.[wIdx] ?? null,
          wind850Dir: s.wind_direction_850hPa?.[wIdx] ?? null,
          danger: daily ? +fireDanger({ ...daily, daysNoRain: dry }).toFixed(2) : null,
          aqi: a.us_aqi?.[aIdx] ?? null,
          pm25: a.pm2_5?.[aIdx] ?? null,
          co: a.carbon_monoxide?.[aIdx] ?? null,
          aod: a.aerosol_optical_depth?.[aIdx] ?? null,
        };
      }),
    };
  }

  locationSummaries() {
    const smokeById = new Map((this.smoke?.points ?? []).map((p) => [p.id, p.series]));
    const now = new Date();
    return this.locations().map((loc) => {
      const air = this.airPoints.get(loc.id);
      const idx = air ? hourIndex(air.times, now) : -1;
      const aqi = idx >= 0 ? air.us_aqi[idx] : null;
      const forecast = idx >= 0 ? air.times.slice(idx, idx + 49).map((t, k) => ({ t, aqi: air.us_aqi[idx + k], pm25: air.pm2_5[idx + k] })) : [];
      // Stored readings, back-filled with the CAMS analysis for the last 24h.
      const byTime = new Map();
      if (idx >= 0) for (let k = Math.max(0, idx - 24); k <= idx; k++) byTime.set(air.times[k], { time: air.times[k], aqi: air.us_aqi[k], pm25: air.pm2_5[k] });
      for (const r of this.db.prepare('SELECT time, us_aqi AS aqi, pm2_5 AS pm25 FROM readings WHERE location_id = ? ORDER BY time DESC LIMIT 168').all(loc.id)) byTime.set(r.time, r);
      const history = [...byTime.values()].sort((x, y) => x.time.localeCompare(y.time));
      const nearbyFires = this.clusters.filter((c) => haversineKm(loc.lat, loc.lon, c.lat, c.lon) <= 100).length;
      return {
        ...loc,
        aqi,
        pm25: idx >= 0 ? air.pm2_5[idx] : null,
        co: idx >= 0 ? air.carbon_monoxide[idx] : null,
        level: aqiLevel(aqi),
        forecast,
        history,
        smoke: smokeById.get(loc.id) ?? [],
        nearbyFires,
        temp: this.field.ready ? this.field.sample('temperature_2m', loc.lat, loc.lon, now) : null,
        rh: this.field.ready ? this.field.sample('relative_humidity_2m', loc.lat, loc.lon, now) : null,
      };
    });
  }

  /** Everything known about an arbitrary point (map click). */
  point(lat, lon) {
    const now = new Date();
    const f = this.field;
    const at = (v, h = 0) => (f.ready ? f.sample(v, lat, lon, new Date(now.getTime() + h * H)) : null);
    const aIdx = hourIndex(this.airGrid.times, now);
    const air = (v, k = aIdx) =>
      bilinear(this.grid, lat, lon, (i, j) => this.airGrid.series[i * this.grid.lons.length + j]?.[v]?.[k]);
    const temp = at('temperature_2m');
    const rh = at('relative_humidity_2m');
    const wind = f.ready ? f.wind(lat, lon, now) : null;
    const nearest = this.clusters
      .map((c) => ({ ...c, distanceKm: haversineKm(lat, lon, c.lat, c.lon) }))
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, 5)
      .map(({ horizons, ...c }) => ({ ...c, distanceKm: +c.distanceKm.toFixed(1) }));
    const cellOf = (cells) => {
      if (!cells) return null;
      const s = config.riskStep / 2;
      return cells.find(([la, lo]) => Math.abs(la - lat) <= s && Math.abs(lo - lon) <= s) ?? null;
    };
    const ignition = (this.ignition?.days ?? []).map((d) => ({ date: d.date, probability: cellOf(d.cells)?.[2] ?? 0, danger: cellOf(d.cells)?.[3] ?? null }));
    const smoke = (this.smoke?.snapshots ?? []).map((s) => ({ hours: s.hours, pm25: cellOf(s.cells)?.[2] ?? 0 }));
    const aqiForecast = [];
    for (let h = 0; h <= 48 && aIdx >= 0; h += 3) {
      const k = aIdx + h;
      if (k >= this.airGrid.times.length) break;
      aqiForecast.push({ t: this.airGrid.times[k], aqi: air('us_aqi', k), pm25: air('pm2_5', k) });
    }
    return {
      lat,
      lon,
      inArea: inBbox(config.bbox, lat, lon),
      weather: { temp, rh, precip: at('precipitation'), wind: wind && { speed: wind.speed, from: wind.dirFrom }, angstrom: temp != null && rh != null ? angstrom(temp, rh) : null },
      air: { aqi: air('us_aqi'), pm25: air('pm2_5'), co: air('carbon_monoxide'), aod: air('aerosol_optical_depth'), level: aqiLevel(air('us_aqi')) },
      aqiForecast,
      ignition,
      smoke,
      nearestFires: nearest,
    };
  }
}
