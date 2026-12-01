import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL,
      kind TEXT NOT NULL,
      severity INTEGER NOT NULL,
      level TEXT NOT NULL,
      location_id TEXT NOT NULL,
      location_name TEXT NOT NULL,
      lat REAL, lon REAL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      value REAL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS alerts_open ON alerts(key) WHERE resolved_at IS NULL;
    CREATE TABLE IF NOT EXISTS watchpoints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      threshold INTEGER NOT NULL DEFAULT 101,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS readings (
      location_id TEXT NOT NULL,
      time TEXT NOT NULL,
      us_aqi REAL,
      pm2_5 REAL,
      PRIMARY KEY (location_id, time)
    );
  `);
  return db;
}
