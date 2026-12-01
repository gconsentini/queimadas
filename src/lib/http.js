const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch with timeout and simple exponential-backoff retries. */
export async function fetchWithRetry(url, { retries = 2, timeoutMs = 30000, as = 'json' } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'queimadas-monitor/0.1' } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split('?')[0]}: ${(await res.text()).slice(0, 200)}`);
      return as === 'text' ? await res.text() : await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(1000 * 2 ** attempt);
    }
  }
  throw lastErr;
}

export { sleep };
