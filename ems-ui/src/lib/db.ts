import { readFileSync } from "node:fs";
import { Pool } from "pg";

/**
 * Connection string resolution mirrors the ingestion app: a mounted secret wins
 * over an environment literal, so no credential is ever baked into an image or a
 * compose file. DATABASE_URL stays supported for local development.
 */
function connectionString(): string {
  const file = process.env.DATABASE_URL_FILE;
  if (file) {
    try {
      return readFileSync(file, "utf8").trim();
    } catch (e) {
      throw new Error(
        `DATABASE_URL_FILE is set to ${file} but could not be read: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }
  }
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "No database configured. Set DATABASE_URL in .env.local (dev) or mount DATABASE_URL_FILE (compose).",
    );
  }
  return url;
}

// One pool per process, created on first query rather than at import.
//
// Eager construction breaks `next build`: collecting page data imports every
// route module, and a build machine has no database. Failing lazily puts the
// error inside the request, where the page's try/catch turns it into the
// "how to connect" panel instead of a crash.
//
// The instance lives on globalThis because dev hot-reload re-evaluates modules,
// and a fresh pool per reload exhausts Postgres connections.
const globalForPg = globalThis as unknown as { emsPool?: Pool };

function getPool(): Pool {
  if (!globalForPg.emsPool) {
    globalForPg.emsPool = new Pool({
      connectionString: connectionString(),
      max: 8,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }
  return globalForPg.emsPool;
}

// ---------------------------------------------------------------------------
// Tiny in-process read cache for slow, long-span time-series queries.
//
// Every page re-runs its queries on each request: the client auto-refreshes on a
// timer, and each concurrent shop-floor viewer is its own request. Short ranges
// (1h/24h/today) scan little and already render in well under a second, so they
// are left UNCACHED — a live view should always be fresh. But a 7d/30d scan of
// the raw hypertable costs several seconds (the 30-day plant rollup alone is
// ~2.4s), and that was being paid again on every refresh and every viewer.
//
// So we memoise only the expensive, long-span read-only `energy_telemetry`
// queries — the 7d/30d presets and custom ranges spanning ≥ 3 days (e.g. the
// "Last month" jump used for billing). This is ISR at the data layer: a 30-day
// aggregate barely moves inside the TTL, and the window shifts by at most that.
// It deliberately caches nothing else — small `device`/`plant` tables are
// mutation-sensitive (a Device-Tree edit must show at once), live windows must
// stay live, and writes must never be cached. Because it stores the actual row
// objects (not a JSON copy), Dates stay Dates and numbers stay numbers — no
// serialization drift. In-flight promises are shared, so a herd of refreshes
// that all miss at once still makes a single round-trip.
//
// EMS_QUERY_CACHE_MS tunes the TTL (default 90s; set 0 to disable entirely).
type CacheEntry = { expires: number; rows: Promise<unknown[]> };
const globalForCache = globalThis as unknown as { emsQueryCache?: Map<string, CacheEntry> };
const queryCache = () => (globalForCache.emsQueryCache ??= new Map<string, CacheEntry>());

const CACHE_TTL_MS = Number(process.env.EMS_QUERY_CACHE_MS ?? 90_000);
const READ_ONLY = /^\s*(?:select|with)\b/i;
const LONG_SPAN_MS = 3 * 86_400_000; // 3 days — the floor for "worth caching"

/** Cache window for a statement, in ms; 0 means "don't cache this one". */
function cacheTtl(text: string): number {
  if (!(CACHE_TTL_MS > 0)) return 0;
  // Only read-only scans of the big time-series table are candidates.
  if (!READ_ONLY.test(text) || !/\benergy_telemetry\b/i.test(text)) return 0;
  // Long preset spans (7d/30d) — the ones that actually hurt.
  if (/interval '(?:7|14|30|60|90) days'/i.test(text)) return CACHE_TTL_MS;
  // Long custom spans: the custom clause interpolates two ISO bounds; cache when
  // they are ≥ 3 days apart (a "Last month"-style window), else leave it live.
  const bounds = [...text.matchAll(/'(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)'/g)].map((m) =>
    Date.parse(m[1]),
  );
  if (bounds.length >= 2 && Math.max(...bounds) - Math.min(...bounds) >= LONG_SPAN_MS) {
    return CACHE_TTL_MS;
  }
  return 0;
}

export async function q<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const ttl = cacheTtl(text);
  if (ttl <= 0) {
    const res = await getPool().query(text, params as never[]);
    return res.rows as T[];
  }

  const key = `${text}\u0000${JSON.stringify(params)}`;
  const cache = queryCache();
  const now = Date.now();

  const hit = cache.get(key);
  if (hit && hit.expires > now) return (await hit.rows) as T[];

  const rows = getPool()
    .query(text, params as never[])
    .then((res) => res.rows);
  cache.set(key, { expires: now + ttl, rows });
  // Never cache a failure: drop the entry so the next request retries.
  rows.catch(() => {
    if (cache.get(key)?.rows === rows) cache.delete(key);
  });
  // Distinct custom ranges accumulate keys; sweep expired ones opportunistically.
  if (cache.size > 256) {
    for (const [k, v] of cache) if (v.expires <= now) cache.delete(k);
  }

  return (await rows) as T[];
}

/** pg hands back bigint and numeric as strings. Everything downstream is a number. */
export const num = (v: unknown): number | null =>
  v === null || v === undefined ? null : Number(v);
