// NASA FIRMS active fires (VIIRS + MODIS) for Mexico, Central America and the Caribbean,
// which INPE's South America files do not cover. Optional: needs a free MAP_KEY.
// https://firms.modaps.eosdis.nasa.gov/api/area/
import { config } from '../config.js';
import { fetchWithRetry } from '../lib/http.js';
import { inBbox } from '../lib/geo.js';
import { utcDateKey } from './inpe.js';

export const FIRMS_SOURCES = ['VIIRS_NOAA20_NRT', 'VIIRS_NOAA21_NRT', 'MODIS_NRT'];
// North of South America; points that INPE already covers are dropped (see coveredByInpe).
export const FIRMS_AREA = { south: 7, north: 33, west: -118, east: -59 };

/** INPE's South America files cover everything south of the Panama–Colombia border. */
export function coveredByInpe(lat, lon) {
  if (lat < 7.2) return true;
  return lat <= 12.6 && lon > -77.3;
}

const SATELLITE = { N20: 'NOAA-20', N21: 'NOAA-21', N: 'NPP', Terra: 'TERRA', Aqua: 'AQUA', T: 'TERRA', A: 'AQUA' };

export function parseFirmsCsv(text, source, bbox = config.bbox) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2 || !lines[0].startsWith('latitude')) return [];
  const header = lines[0].split(',');
  const col = Object.fromEntries(header.map((h, i) => [h, i]));
  const out = [];
  for (let k = 1; k < lines.length; k++) {
    const c = lines[k].split(',');
    const lat = Number(c[col.latitude]);
    const lon = Number(c[col.longitude]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !inBbox(bbox, lat, lon) || coveredByInpe(lat, lon)) continue;
    const hhmm = c[col.acq_time].padStart(4, '0');
    const time = `${c[col.acq_date]}T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00Z`;
    const frp = Number(c[col.frp]);
    out.push({
      id: `${source}:${lat}:${lon}:${time}`,
      lat,
      lon,
      time,
      satellite: SATELLITE[c[col.satellite]] ?? c[col.satellite],
      municipality: null,
      state: null,
      country: 'Mexico, Central America & Caribbean',
      biome: null,
      daysNoRain: null,
      precip: null,
      fireRisk: null,
      frp: Number.isFinite(frp) ? frp : null,
    });
  }
  return out;
}

const dayCache = new Map();

export async function loadFirmsHotspots(days = config.fireHistoryDays, now = new Date()) {
  if (!config.firmsKey) return [];
  const area = [FIRMS_AREA.west, FIRMS_AREA.south, FIRMS_AREA.east, FIRMS_AREA.north].join(',');
  const todayKey = utcDateKey(now);
  const jobs = [];
  for (let d = days - 1; d >= 0; d--) {
    const date = new Date(now.getTime() - d * 86400000).toISOString().slice(0, 10);
    for (const source of FIRMS_SOURCES) {
      const key = `${source}|${date}`;
      jobs.push(
        (async () => {
          if (date.replaceAll('-', '') !== todayKey && dayCache.has(key)) return dayCache.get(key);
          const url = `${config.sources.firms}/${config.firmsKey}/${source}/${area}/1/${date}`;
          const text = await fetchWithRetry(url, { as: 'text', timeoutMs: 60000 }).catch((err) => {
            console.warn(`[firms] ${source} ${date}: ${err.message.replace(config.firmsKey, '***')}`);
            return null;
          });
          if (text == null) return dayCache.get(key) ?? [];
          const parsed = parseFirmsCsv(text, source);
          dayCache.set(key, parsed);
          return parsed;
        })(),
      );
    }
  }
  return (await Promise.all(jobs)).flat();
}
