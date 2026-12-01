// Open-Meteo weather forecast + CAMS air-quality forecast (no API key required).
// https://open-meteo.com/en/docs  ·  https://open-meteo.com/en/docs/air-quality-api
import { config } from '../config.js';
import { readFileSync } from 'node:fs';
import { fetchWithRetry, sleep } from '../lib/http.js';

export const WEATHER_VARS = [
  'temperature_2m',
  'relative_humidity_2m',
  'precipitation',
  'wind_speed_10m',
  'wind_direction_10m',
  'wind_speed_850hPa',
  'wind_direction_850hPa',
];

export const AIR_VARS = ['us_aqi', 'pm2_5', 'pm10', 'carbon_monoxide', 'aerosol_optical_depth'];

const CHUNK = 100;

// Open-Meteo counts every location of a multi-location request as one call and
// allows 600 calls per minute; stay under that with a rolling one-minute budget.
const MINUTE_BUDGET = 450;
const recentCalls = []; // [timestamp, count]
async function throttle(count) {
  for (;;) {
    const cutoff = Date.now() - 60000;
    while (recentCalls.length && recentCalls[0][0] < cutoff) recentCalls.shift();
    const used = recentCalls.reduce((a, [, n]) => a + n, 0);
    if (used + count <= MINUTE_BUDGET) break;
    await sleep(recentCalls[0][0] + 60000 - Date.now() + 250);
  }
  recentCalls.push([Date.now(), count]);
}

/**
 * Fetches hourly series for many points, batching locations per request.
 * Returns { times: string[], series: Array<Record<var, number[]>> } aligned with `points`.
 */
async function fetchSeries(baseUrl, points, vars, extra) {
  const series = [];
  let times = null;
  for (let k = 0; k < points.length; k += CHUNK) {
    const chunk = points.slice(k, k + CHUNK);
    const params = new URLSearchParams({
      latitude: chunk.map((p) => p.lat.toFixed(3)).join(','),
      longitude: chunk.map((p) => p.lon.toFixed(3)).join(','),
      hourly: vars.join(','),
      timezone: 'GMT',
      ...extra,
    });
    await throttle(chunk.length);
    const body = await fetchWithRetry(`${baseUrl}?${params}`);
    const list = Array.isArray(body) ? body : [body];
    for (const loc of list) {
      times ??= loc.hourly.time.map((t) => t + ':00Z');
      series.push(Object.fromEntries(vars.map((v) => [v, loc.hourly[v] ?? []])));
    }
  }
  return { times: times ?? [], series };
}

// Past days feed the ignition model's training set (it needs the weather of each past fire day).
export function fetchWeather(points, pastDays = config.fireHistoryDays - 1) {
  return fetchSeries(config.sources.weather, points, WEATHER_VARS, { past_days: String(pastDays), forecast_days: '3' });
}

export function fetchAirQuality(points) {
  return fetchSeries(config.sources.air, points, AIR_VARS, { past_days: '1', forecast_days: '3' });
}

/** Index of the hourly slot closest to `date`. */
export function hourIndex(times, date = new Date()) {
  if (!times.length) return -1;
  const t0 = Date.parse(times[0]);
  const idx = Math.round((date.getTime() - t0) / 3600000);
  return Math.min(Math.max(idx, 0), times.length - 1);
}

/**
 * Which grid nodes to fetch: land nodes plus their direct neighbours (so coastal
 * interpolation and smoke transport over the coast still work). Uses the bundled
 * elevation grid when it matches, otherwise asks the Open-Meteo elevation API.
 */
export async function landMask(grid, bbox) {
  let elevation = null;
  try {
    const bundled = JSON.parse(readFileSync(new URL('../data/elevation-latin-america-2.5.json', import.meta.url), 'utf8'));
    const b = bundled.bbox;
    if (bundled.step === grid.step && b.south === bbox.south && b.west === bbox.west && bundled.elevation.length === grid.nodes.length) elevation = bundled.elevation;
  } catch {}
  if (!elevation) {
    elevation = [];
    for (let k = 0; k < grid.nodes.length; k += CHUNK) {
      const chunk = grid.nodes.slice(k, k + CHUNK);
      await throttle(chunk.length);
      const params = new URLSearchParams({ latitude: chunk.map((p) => p.lat).join(','), longitude: chunk.map((p) => p.lon).join(',') });
      elevation.push(...(await fetchWithRetry(`${config.sources.elevation}?${params}`)).elevation);
    }
  }
  const cols = grid.lons.length;
  const land = elevation.map((e) => e > 0);
  return grid.nodes.map((n) => {
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++) {
        const i = n.i + di;
        const j = n.j + dj;
        if (i >= 0 && i < grid.lats.length && j >= 0 && j < cols && land[i * cols + j]) return true;
      }
    return false;
  });
}
