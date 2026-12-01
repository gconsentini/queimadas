// Small JSON cache on disk so restarts don't spend API quota re-fetching fresh data.
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.js';

const file = (name) => join(config.cacheDir, `${name}.json`);

/** Returns the cached value if it was saved less than `maxAgeMin` minutes ago. */
export function loadCache(name, maxAgeMin) {
  try {
    const { savedAt, data } = JSON.parse(readFileSync(file(name), 'utf8'));
    return Date.now() - savedAt < maxAgeMin * 60000 ? data : null;
  } catch {
    return null;
  }
}

export function saveCache(name, data) {
  try {
    mkdirSync(config.cacheDir, { recursive: true });
    writeFileSync(file(name) + '.tmp', JSON.stringify({ savedAt: Date.now(), data }));
    renameSync(file(name) + '.tmp', file(name));
  } catch (err) {
    console.warn(`[cache] could not save ${name}: ${err.message}`);
  }
}
