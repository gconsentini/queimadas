import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { AlertEngine, evaluateLocation } from '../src/alerts/engine.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const loc = { id: 'manaus', name: 'Manaus', lat: -3.1, lon: -60, threshold: 101 };

function airSeries(values) {
  const start = Date.parse('2026-12-01T00:00:00Z');
  return {
    times: values.map((_, k) => new Date(start + k * 3600000).toISOString()),
    us_aqi: values,
    pm2_5: values.map((v) => v / 3),
  };
}

test('current AQI over threshold raises an alert with the right category', () => {
  const air = airSeries(new Array(48).fill(160));
  const c = evaluateLocation(loc, air, NOW);
  const cur = c.find((x) => x.kind === 'aqi-current');
  assert.equal(cur.level, 'unhealthy');
  assert.equal(cur.severity, 3);
});

test('forecast worsening, fast rise, smoke plume and nearby fire', () => {
  const values = new Array(60).fill(40);
  for (let k = 6; k <= 12; k++) values[k] = 40 + (k - 6) * 12; // 40 → 112 at 12:00
  for (let k = 30; k < 40; k++) values[k] = 220;
  const air = airSeries(values);
  const smoke = new Array(49).fill(0).map((_, h) => (h > 10 ? 40 : 0));
  const fires = [{ lat: -3.15, lon: -60.05, frp: 300 }];
  const kinds = evaluateLocation(loc, air, NOW, smoke, fires).map((c) => c.kind).sort();
  assert.deepEqual(kinds, ['aqi-current', 'aqi-forecast', 'aqi-rising', 'fire-nearby', 'smoke-plume']);
});

test('clean air raises nothing', () => {
  assert.deepEqual(evaluateLocation(loc, airSeries(new Array(48).fill(30)), NOW, new Array(49).fill(2), []), []);
});

test('engine de-duplicates, escalates and resolves', () => {
  const db = openDb(':memory:');
  const engine = new AlertEngine(db);
  const events = [];
  engine.on('alert', (e) => events.push(e.type));
  const cond = (severity) => ({ kind: 'aqi-current', locationId: 'manaus', locationName: 'Manaus', lat: 0, lon: 0, severity, level: 'x', title: 't', message: 'm', value: 1 });

  engine.sync([cond(2)], NOW);
  engine.sync([cond(2)], NOW);
  assert.deepEqual(events, ['new']);
  engine.sync([cond(3)], NOW);
  assert.deepEqual(events, ['new', 'escalated']);
  assert.equal(engine.active().length, 1);
  engine.sync([], NOW);
  assert.deepEqual(events, ['new', 'escalated', 'resolved']);
  assert.equal(engine.active().length, 0);
  assert.equal(engine.recent().length, 1);
});
