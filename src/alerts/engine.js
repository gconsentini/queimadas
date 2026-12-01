// Air-quality alert engine.
//
// For every monitored location (cities + user watch points) it evaluates:
//   aqi-current   AQI right now at/above the location threshold
//   aqi-forecast  CAMS forecast reaches a worse category within 48h
//   aqi-rising    AQI rose by 50+ points over the last 6 hours
//   smoke-plume   the smoke transport model brings ≥ 25 µg/m³ of fire PM2.5 within 48h
//   fire-nearby   a significant active fire within 25 km
// Alerts are de-duplicated by (kind, location): a new alert is raised once, updated
// while it lasts, re-notified only when it escalates, and resolved when it clears.
import { EventEmitter } from 'node:events';
import { aqiLevel, aqiLevels } from '../config.js';
import { haversineKm } from '../lib/geo.js';

export const SMOKE_ALERT_UG = 25;
export const FIRE_NEARBY_KM = 25;
export const FIRE_NEARBY_MIN_FRP = 50;

const fmtTime = (iso) => new Date(iso).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

/**
 * Pure evaluation: returns the list of conditions currently true for one location.
 * @param loc   { id, name, lat, lon, threshold }
 * @param air   { times, us_aqi, pm2_5 } hourly CAMS series
 * @param now   Date
 * @param smoke hourly modelled fire PM2.5 (µg/m³) starting at `now`
 * @param clusters active fire clusters
 */
export function evaluateLocation(loc, air, now, smoke = [], clusters = []) {
  const out = [];
  const threshold = loc.threshold ?? 101;
  const nowMs = now.getTime();
  const idxNow = air?.times?.length ? Math.max(0, Math.min(air.times.length - 1, Math.round((nowMs - Date.parse(air.times[0])) / 3600000))) : -1;
  const aqiNow = idxNow >= 0 ? air.us_aqi[idxNow] : null;
  const pmNow = idxNow >= 0 ? air.pm2_5[idxNow] : null;
  const base = { locationId: loc.id, locationName: loc.name, lat: loc.lat, lon: loc.lon };

  if (aqiNow != null && aqiNow >= threshold) {
    const lvl = aqiLevel(aqiNow);
    out.push({
      ...base,
      kind: 'aqi-current',
      severity: lvl.rank,
      level: lvl.key,
      value: aqiNow,
      title: `${lvl.label} air in ${loc.name}`,
      message: `US AQI is ${Math.round(aqiNow)} (PM2.5 ${pmNow?.toFixed(1) ?? '?'} µg/m³). ${advice(lvl.rank)}`,
    });
  }

  if (idxNow >= 0) {
    let peak = null;
    for (let k = idxNow + 1; k < Math.min(air.times.length, idxNow + 49); k++) {
      const v = air.us_aqi[k];
      if (v != null && (peak == null || v > peak.v)) peak = { v, t: air.times[k] };
    }
    const nowRank = aqiLevel(aqiNow ?? 0)?.rank ?? 0;
    const peakLvl = peak && aqiLevel(peak.v);
    if (peak && peak.v >= threshold && peakLvl.rank > nowRank) {
      out.push({
        ...base,
        kind: 'aqi-forecast',
        severity: peakLvl.rank,
        level: peakLvl.key,
        value: peak.v,
        title: `Air quality forecast to worsen in ${loc.name}`,
        message: `AQI expected to reach ${Math.round(peak.v)} (${peakLvl.label}) around ${fmtTime(peak.t)}; now ${aqiNow == null ? 'n/a' : Math.round(aqiNow)}.`,
      });
    }
    const past = air.us_aqi[idxNow - 6];
    if (aqiNow != null && past != null && aqiNow - past >= 50 && aqiNow >= 75) {
      const lvl = aqiLevel(aqiNow);
      out.push({
        ...base,
        kind: 'aqi-rising',
        severity: Math.max(1, lvl.rank),
        level: lvl.key,
        value: aqiNow - past,
        title: `Air quality deteriorating fast in ${loc.name}`,
        message: `AQI rose from ${Math.round(past)} to ${Math.round(aqiNow)} in the last 6 hours.`,
      });
    }
  }

  const smokePeak = smoke.reduce((best, v, h) => (v > best.v ? { v, h } : best), { v: 0, h: 0 });
  if (smokePeak.v >= SMOKE_ALERT_UG) {
    const eta = smoke.findIndex((v) => v >= SMOKE_ALERT_UG);
    const severity = smokePeak.v >= 55.5 ? 3 : smokePeak.v >= 35.5 ? 2 : 1;
    out.push({
      ...base,
      kind: 'smoke-plume',
      severity,
      level: aqiLevels[severity].key,
      value: smokePeak.v,
      title: `Smoke plume heading to ${loc.name}`,
      message:
        eta === 0
          ? `Fire smoke over ${loc.name} now; model estimates up to ${Math.round(smokePeak.v)} µg/m³ of fire PM2.5 within ${smokePeak.h}h.`
          : `Smoke transport model expects fire smoke in ~${eta}h, peaking at ~${Math.round(smokePeak.v)} µg/m³ PM2.5 in ${smokePeak.h}h.`,
    });
  }

  const near = clusters
    .filter((c) => c.frp >= FIRE_NEARBY_MIN_FRP)
    .map((c) => ({ c, d: haversineKm(loc.lat, loc.lon, c.lat, c.lon) }))
    .filter((x) => x.d <= FIRE_NEARBY_KM)
    .sort((a, b) => b.c.frp - a.c.frp);
  if (near.length) {
    const { c, d } = near[0];
    const severity = c.frp >= 500 ? 3 : c.frp >= 200 ? 2 : 1;
    out.push({
      ...base,
      kind: 'fire-nearby',
      severity,
      level: aqiLevels[severity].key,
      value: c.frp,
      title: `Active fire near ${loc.name}`,
      message: `${near.length} active fire cluster(s) within ${FIRE_NEARBY_KM} km; the largest is ${d.toFixed(0)} km away with ${Math.round(c.frp)} MW of radiative power.`,
    });
  }
  return out;
}

function advice(rank) {
  return [
    '',
    'Unusually sensitive people should limit prolonged outdoor exertion.',
    'Children, elderly and people with heart or lung disease should reduce outdoor activity.',
    'Everyone should reduce prolonged outdoor exertion; sensitive groups should avoid it.',
    'Avoid outdoor activity; keep windows closed and use filtration if possible.',
    'Health emergency: stay indoors with filtered air.',
  ][rank];
}

export class AlertEngine extends EventEmitter {
  constructor(db, { webhookUrl = '' } = {}) {
    super();
    this.db = db;
    this.webhookUrl = webhookUrl;
  }

  /** Reconciles the currently-true conditions with the stored open alerts. */
  sync(conditions, now = new Date()) {
    const ts = now.toISOString();
    const open = new Map(this.db.prepare('SELECT * FROM alerts WHERE resolved_at IS NULL').all().map((a) => [a.key, a]));
    const seen = new Set();
    const changes = [];
    for (const c of conditions) {
      const key = `${c.kind}:${c.locationId}`;
      seen.add(key);
      const existing = open.get(key);
      if (!existing) {
        const { lastInsertRowid } = this.db
          .prepare(`INSERT INTO alerts (key, kind, severity, level, location_id, location_name, lat, lon, title, message, value, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(key, c.kind, c.severity, c.level, c.locationId, c.locationName, c.lat, c.lon, c.title, c.message, c.value, ts, ts);
        changes.push({ type: 'new', alert: this.get(lastInsertRowid) });
      } else {
        this.db
          .prepare('UPDATE alerts SET severity = ?, level = ?, title = ?, message = ?, value = ?, updated_at = ? WHERE id = ?')
          .run(c.severity, c.level, c.title, c.message, c.value, ts, existing.id);
        if (c.severity > existing.severity) changes.push({ type: 'escalated', alert: this.get(existing.id) });
      }
    }
    for (const [key, a] of open) {
      if (seen.has(key)) continue;
      this.db.prepare('UPDATE alerts SET resolved_at = ?, updated_at = ? WHERE id = ?').run(ts, ts, a.id);
      changes.push({ type: 'resolved', alert: this.get(a.id) });
    }
    for (const ch of changes) {
      this.emit('alert', ch);
      if (ch.type !== 'resolved') this.notify(ch).catch((err) => console.warn('[alerts] webhook failed:', err.message));
    }
    return changes;
  }

  get(id) {
    return this.db.prepare('SELECT * FROM alerts WHERE id = ?').get(id);
  }

  active() {
    return this.db.prepare('SELECT * FROM alerts WHERE resolved_at IS NULL ORDER BY severity DESC, updated_at DESC').all();
  }

  recent(limit = 50) {
    return this.db.prepare('SELECT * FROM alerts ORDER BY updated_at DESC LIMIT ?').all(limit);
  }

  async notify({ type, alert }) {
    if (!this.webhookUrl) return;
    const icon = ['🟢', '🟡', '🟠', '🔴', '🟣', '🟤'][alert.severity] ?? '⚠️';
    const text = `${icon} ${type === 'escalated' ? '[ESCALATED] ' : ''}${alert.title}\n${alert.message}`;
    // `text` is understood by Slack/Mattermost/Google Chat, `content` by Discord.
    await fetch(this.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, content: text, alert }),
      signal: AbortSignal.timeout(10000),
    });
  }
}
