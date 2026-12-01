import { test } from 'node:test';
import assert from 'node:assert/strict';
import { haversineKm, destination, windToUV, uvToWind, gridNodes } from '../src/lib/geo.js';
import { fireDanger, angstrom } from '../src/models/fireDanger.js';
import { WeatherField } from '../src/models/field.js';
import { clusterHotspots, dedupeDaily } from '../src/models/clusters.js';
import { lengthToBreadth, forecastSpread } from '../src/models/spread.js';
import { fitLogistic, predict, auc, precisionAtK, forecastIgnition } from '../src/models/ignition.js';
import { forecastSmoke } from '../src/models/smoke.js';
import { parseDailyCsv } from '../src/sources/inpe.js';

const bbox = { south: -10, north: 0, west: -60, east: -50 };
const NOW = new Date('2026-12-01T12:00:00Z');

/** Uniform synthetic weather: wind blowing FROM `dirFrom`, hot and dry. */
function syntheticField({ dirFrom = 270, speed = 20, rh = 30, temp = 34, precip = 0 } = {}) {
  const grid = gridNodes(bbox, 2);
  const start = Date.parse('2026-11-25T00:00:00Z');
  const hours = 9 * 24;
  const times = Array.from({ length: hours }, (_, k) => new Date(start + k * 3600000).toISOString());
  const series = grid.nodes.map(() => {
    const c = (v) => new Array(hours).fill(v);
    return {
      temperature_2m: c(temp),
      relative_humidity_2m: c(rh),
      precipitation: c(precip),
      wind_speed_10m: c(speed),
      wind_direction_10m: c(dirFrom),
      wind_speed_850hPa: c(speed),
      wind_direction_850hPa: c(dirFrom),
    };
  });
  return new WeatherField(grid, times, series);
}

test('geo helpers', () => {
  assert.ok(Math.abs(haversineKm(0, 0, 0, 1) - 111.2) < 0.5);
  const [lat, lon] = destination(0, 0, 90, 111.2);
  assert.ok(Math.abs(lat) < 1e-6 && Math.abs(lon - 1) < 0.01);
  // Wind from the west moves air east (+u).
  const { u, v } = windToUV(10, 270);
  assert.ok(u > 9.99 && Math.abs(v) < 1e-9);
  assert.ok(Math.abs(uvToWind(u, v).dirFrom - 270) < 1e-6);
});

test('fire danger rises with dryness, heat, wind and drought; rain suppresses it', () => {
  const dry = fireDanger({ tMax: 36, rhMin: 20, windMax: 30, precip: 0, daysNoRain: 40 });
  const humid = fireDanger({ tMax: 26, rhMin: 75, windMax: 5, precip: 0, daysNoRain: 1 });
  const rained = fireDanger({ tMax: 36, rhMin: 20, windMax: 30, precip: 20, daysNoRain: 40 });
  assert.ok(dry > 0.8, `dry=${dry}`);
  assert.ok(humid < 0.1, `humid=${humid}`);
  assert.ok(rained < dry * 0.1);
  assert.ok(angstrom(35, 25) < 2.5);
});

test('weather field interpolates wind consistently', () => {
  const f = syntheticField({ dirFrom: 90, speed: 15 });
  const w = f.wind(-5, -55, NOW);
  assert.ok(Math.abs(w.speed - 15) < 1e-9);
  assert.ok(Math.abs(w.dirFrom - 90) < 1e-6);
  assert.equal(f.nodeDryDays(0, new Date('2026-12-01T00:00:00Z')).days, 6);
});

test('INPE CSV parsing and missing values', () => {
  const csv = [
    'id,lat,lon,data_hora_gmt,satelite,municipio,estado,pais,municipio_id,estado_id,pais_id,numero_dias_sem_chuva,precipitacao,risco_fogo,bioma,frp',
    'a,  -3.2, -54.5,2026-11-30 17:20:00,AQUA_M-T,X,PARÁ,Brasil,1,15,33,18,0.0,-999,Amazônia,96.5',
    'b,  -30.0, -54.5,2026-11-30 17:20:00,AQUA_M-T,Y,RS,Brasil,1,15,33,1,0.0,0.5,Pampa,',
  ].join('\n');
  const rows = parseDailyCsv(csv, { south: -20, north: 5, west: -75, east: -40 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].time, '2026-11-30T17:20:00Z');
  assert.equal(rows[0].fireRisk, null);
  assert.equal(rows[0].frp, 96.5);
});

test('clustering merges nearby hotspots and takes FRP per overpass', () => {
  const t = '2026-12-01T10:00:00Z';
  const hs = [
    { lat: -5, lon: -55, time: t, satellite: 'A', frp: 10 },
    { lat: -5.02, lon: -55, time: t, satellite: 'A', frp: 20 },
    { lat: -5.01, lon: -55.01, time: t, satellite: 'B', frp: 50 }, // same fire, other satellite
    { lat: -7, lon: -57, time: t, satellite: 'A', frp: 5 },
  ];
  const clusters = clusterHotspots(hs);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].detections, 3);
  assert.equal(clusters[0].frp, 50);
  assert.equal(dedupeDaily([...hs, { ...hs[0] }]).length, 4);
});

test('spread ellipse elongates downwind', () => {
  assert.equal(lengthToBreadth(0), 1);
  assert.ok(lengthToBreadth(40) > lengthToBreadth(10));
  const field = syntheticField({ dirFrom: 270, speed: 25 }); // blowing east
  const [c] = forecastSpread([{ lat: -5, lon: -55, radiusKm: 1, biome: 'Cerrado', daysNoRain: 30, frp: 100 }], field, NOW);
  const h24 = c.horizons.find((h) => h.hours === 24);
  const lons = h24.polygon.map((p) => p[1]);
  const east = Math.max(...lons) - -55;
  const west = -55 - Math.min(...lons);
  assert.ok(east > west * 2, `east=${east} west=${west}`);
  assert.ok(c.horizons[0].headKm < h24.headKm);
});

test('logistic regression, AUC and precision@k', () => {
  const X = [];
  const y = [];
  for (let i = 0; i < 400; i++) {
    const x = (i % 20) / 10;
    X.push([1, x]);
    y.push(x > 1 ? 1 : 0);
  }
  const beta = fitLogistic(X, y, { lambda: 0.01 });
  assert.ok(beta[1] > 0);
  assert.ok(predict(beta, [1, 1.9]) > 0.9 && predict(beta, [1, 0.1]) < 0.1);
  assert.equal(auc([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1]), 1);
  assert.equal(auc([0.9, 0.8, 0.2, 0.1], [0, 0, 1, 1]), 0);
  assert.equal(precisionAtK([0.9, 0.1, 0.8, 0.2], [1, 0, 0, 1]), 0.5);
});

test('ignition model learns persistence and forecasts three days', () => {
  const field = syntheticField();
  const hotspots = [];
  // A persistent fire front around (-5, -55) burning every day, plus random noise elsewhere.
  for (let d = 0; d < 7; d++) {
    const day = new Date(Date.parse('2026-11-25T15:00:00Z') + d * 86400000).toISOString();
    for (let k = 0; k < 5; k++) hotspots.push({ lat: -5 + k * 0.1, lon: -55 + d * 0.05, time: day, daysNoRain: 20 });
    hotspots.push({ lat: -1 - (d % 3), lon: -51 - d, time: day, daysNoRain: 20 });
  }
  const out = forecastIgnition(hotspots, field, NOW, { bbox, step: 0.5, historyDays: 7 });
  assert.equal(out.days.length, 3);
  assert.ok(out.coefficients.fireYesterday > 0);
  const cellP = (day, lat, lon) => day.cells.find(([la, lo]) => Math.abs(la - lat) <= 0.25 && Math.abs(lo - lon) <= 0.25)?.[2] ?? 0;
  assert.ok(cellP(out.days[0], -4.9, -54.7) > cellP(out.days[0], -9, -59));
  assert.ok(out.metrics && out.metrics.auc > 0.5);
});

test('smoke is transported downwind', () => {
  const field = syntheticField({ dirFrom: 270, speed: 20 }); // towards the east
  const city = { id: 'east', lat: -5, lon: -53 }; // ~220 km east of the fire
  const upwind = { id: 'west', lat: -5, lon: -57.5 };
  const out = forecastSmoke([{ lat: -5, lon: -55, frp: 500 }], field, [city, upwind], NOW, { bbox, step: 0.5, horizon: 24, maxParticles: 4000 });
  const [east, west] = out.points;
  assert.ok(Math.max(...east.series) > 1, `east max=${Math.max(...east.series)}`);
  assert.ok(Math.max(...east.series) > 10 * Math.max(0.1, ...west.series));
  const last = out.snapshots.at(-1);
  const meanLon = last.cells.reduce((a, c) => a + c[1] * c[2], 0) / last.cells.reduce((a, c) => a + c[2], 0);
  assert.ok(meanLon > -55, `plume centre ${meanLon}`);
});

test('FIRMS parsing keeps only areas INPE does not cover', async () => {
  const { parseFirmsCsv, coveredByInpe } = await import('../src/sources/firms.js');
  const csv = [
    'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight',
    '17.5,-92.1,330.1,0.4,0.4,2026-11-30,742,N20,VIIRS,n,2.0NRT,290.1,12.3,N', // Mexico
    '8.6,-80.2,330.1,0.4,0.4,2026-11-30,1830,N21,VIIRS,n,2.0NRT,290.1,4.1,D', // Panama
    '9.0,-67.4,330.1,0.4,0.4,2026-11-30,1830,N21,VIIRS,n,2.0NRT,290.1,4.1,D', // Venezuela (INPE)
  ].join('\n');
  const rows = parseFirmsCsv(csv, 'VIIRS_NOAA20_NRT', { south: -56, north: 33, west: -118, east: -34 });
  assert.deepEqual(rows.map((r) => r.lat), [17.5, 8.6]);
  assert.equal(rows[0].time, '2026-11-30T07:42:00Z');
  assert.equal(rows[0].satellite, 'NOAA-20');
  assert.ok(coveredByInpe(-10, -60) && coveredByInpe(10, -70) && !coveredByInpe(15, -88));
});
