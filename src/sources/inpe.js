// INPE "Programa Queimadas" daily hotspot files for South America (no API key required).
// https://terrabrasilis.dpi.inpe.br/queimadas/portal/
import { config } from '../config.js';
import { fetchWithRetry } from '../lib/http.js';
import { inBbox } from '../lib/geo.js';

// Reference satellite INPE uses for comparable historical counts.
export const REFERENCE_SATELLITE = 'AQUA_M-T';

const NUMERIC_MISSING = new Set(['', '-999', '-999.0', '-999.00']);
const num = (s) => (NUMERIC_MISSING.has(s?.trim() ?? '') ? null : Number(s));

export function utcDateKey(date) {
  return date.toISOString().slice(0, 10).replaceAll('-', '');
}

/** Parses an INPE daily CSV into hotspot objects, keeping only those inside `bbox`. */
export function parseDailyCsv(text, bbox = config.bbox) {
  const lines = text.split(/\r?\n/);
  const header = lines[0].split(',').map((h) => h.trim());
  const col = Object.fromEntries(header.map((h, i) => [h, i]));
  const out = [];
  for (let k = 1; k < lines.length; k++) {
    const line = lines[k];
    if (!line) continue;
    const c = line.split(',');
    const lat = Number(c[col.lat]);
    const lon = Number(c[col.lon]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !inBbox(bbox, lat, lon)) continue;
    out.push({
      id: c[col.id],
      lat,
      lon,
      time: c[col.data_hora_gmt].replace(' ', 'T') + 'Z',
      satellite: c[col.satelite],
      municipality: c[col.municipio],
      municipalityId: c[col.municipio_id] ? Number(c[col.municipio_id]) : null,
      state: c[col.estado],
      country: c[col.pais],
      biome: c[col.bioma] || null,
      daysNoRain: num(c[col.numero_dias_sem_chuva]),
      precip: num(c[col.precipitacao]),
      fireRisk: num(c[col.risco_fogo]),
      frp: num(c[col.frp]),
    });
  }
  return out;
}

const dayCache = new Map(); // dateKey -> hotspots (completed days never change much)

/** Loads hotspots for the last `days` UTC days (today included). */
export async function loadHotspots(days = config.fireHistoryDays, now = new Date()) {
  const todayKey = utcDateKey(now);
  const keys = [];
  for (let d = days - 1; d >= 0; d--) keys.push(utcDateKey(new Date(now.getTime() - d * 86400000)));

  const results = await Promise.all(
    keys.map(async (key) => {
      if (key !== todayKey && dayCache.has(key)) return dayCache.get(key);
      const text = await fetchWithRetry(`${config.sources.inpe}/focos_diario_${key}.csv`, { as: 'text', timeoutMs: 60000 }).catch((err) => {
        console.warn(`[inpe] ${key}: ${err.message}`);
        return null;
      });
      if (text == null) return dayCache.get(key) ?? [];
      const parsed = parseDailyCsv(text);
      dayCache.set(key, parsed);
      return parsed;
    }),
  );
  for (const key of dayCache.keys()) if (!keys.includes(key)) dayCache.delete(key);
  return results.flat();
}
