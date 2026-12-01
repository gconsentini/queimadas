// Open-Meteo weather forecast + CAMS air-quality forecast (no API key required).
// https://open-meteo.com/en/docs  ·  https://open-meteo.com/en/docs/air-quality-api
import { config } from '../config.js';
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
    const body = await fetchWithRetry(`${baseUrl}?${params}`);
    const list = Array.isArray(body) ? body : [body];
    for (const loc of list) {
      times ??= loc.hourly.time.map((t) => t + ':00Z');
      series.push(Object.fromEntries(vars.map((v) => [v, loc.hourly[v] ?? []])));
    }
    if (k + CHUNK < points.length) await sleep(1500);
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
