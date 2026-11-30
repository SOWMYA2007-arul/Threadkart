/**
 * Simulated shopper demand for developing and demonstrating Demand Intelligence.
 *
 *   npm run demand:simulate               12 weeks of simulated searches, clicks, cart adds and purchases
 *   npm run demand:simulate -- --reset    only delete previously simulated events
 *
 * Every row written here has is_synthetic = true. The admin dashboard excludes these rows unless
 * "Include simulated data" is switched on, and labels the view when it is. Refuses to run in production.
 *
 * Result counts are NOT invented: every simulated query is run through the real search engine against the
 * current catalogue, so "no results" means the catalogue really has nothing for it.
 *
 * The scenario (which themes rise, fall or go unmet) is written down in THEMES below, so the dashboard's
 * findings can be checked against what was planted.
 */
import { productQuerySchema } from '@threadkart/shared';
import { env } from '../src/config/env.js';
import { closePool, pool, type Queryable } from '../src/db/pool.js';
import { refreshPopularity } from '../src/lib/popularity.js';
import { withTransaction } from '../src/db/tx.js';
import { hmacHex } from '../src/lib/crypto.js';
import { searchProgressive } from '../src/modules/catalogue/catalogue.repo.js';
import { normalizeQuery } from '../src/modules/catalogue/search-text.js';

const WEEKS = 12;
const ACTORS = 3000;
const DAY = 86_400_000;

type Curve = (week: number) => number; // expected distinct searchers in week 0 (oldest) .. WEEKS-1 (current)
const steady = (n: number): Curve => () => n;
const ramp = (from: number, to: number): Curve => (w) => from + ((to - from) * w) / (WEEKS - 1);
/** Peaks in `peakWeek`, e.g. the run-up to Diwali. */
const peak = (base: number, top: number, peakWeek: number, width = 2): Curve => (w) => base + (top - base) * Math.exp(-((w - peakWeek) ** 2) / (2 * width ** 2));

interface Theme {
  id: string;
  /** Planted ground truth, for checking the dashboard. */
  planted: 'steady' | 'rising' | 'falling' | 'tiny';
  queries: string[];
  colours?: string[];
  assistant?: Record<string, string[]>;
  curve: Curve;
  click: number;
  cart: number;
  buy: number;
}

export const THEMES: Theme[] = [
  { id: 'floral cotton', planted: 'steady', curve: steady(26), click: 0.55, cart: 0.2, buy: 0.5, colours: ['blue', 'pink', 'yellow'],
    queries: ['floral cotton', 'cotton flower print', 'floral print cotton fabric', 'flower printed cotton material', 'phool print cotton', 'florel cotton', 'floral cotton for kurti'],
    assistant: { materials: ['COTTON'], patterns: ['FLORAL'] } },
  { id: 'cotton', planted: 'steady', curve: steady(32), click: 0.5, cart: 0.18, buy: 0.5, colours: ['white', 'black'],
    queries: ['cotton fabric', 'pure cotton', 'suti kapda', 'cotton material', 'cotton cloth for kurti'], assistant: { materials: ['COTTON'] } },
  { id: 'banarasi', planted: 'falling', curve: peak(8, 34, 7.5, 1.6), click: 0.6, cart: 0.15, buy: 0.45, colours: ['red', 'gold'],
    queries: ['banarasi silk', 'banarsi silk saree', 'benarasi fabric', 'banarasi brocade'], assistant: { materials: ['SILK'], keywords: ['banarasi'] } },
  { id: 'georgette', planted: 'steady', curve: steady(14), click: 0.5, cart: 0.16, buy: 0.5, queries: ['georgette fabric', 'jorjet', 'georgette for saree'] },
  { id: 'velvet', planted: 'rising', curve: ramp(3, 24), click: 0.55, cart: 0.12, buy: 0.4, colours: ['maroon', 'bottle green', 'black'],
    queries: ['velvet fabric', 'velvet for winter', 'velvet material for blouse', 'velvat fabric'], assistant: { keywords: ['velvet'] } },
  { id: 'organic cotton', planted: 'steady', curve: steady(11), click: 0.45, cart: 0.12, buy: 0.4,
    queries: ['organic cotton', 'organic cotton fabric', 'organic cotton for baby clothes', 'orgainc cotton'], assistant: { materials: ['COTTON'], keywords: ['organic'] } },
  { id: 'bamboo', planted: 'rising', curve: ramp(1, 15), click: 0.4, cart: 0.1, buy: 0.4,
    queries: ['bamboo fabric', 'bamboo fabric for towels', 'bambo fabric', 'bamboo material'], assistant: { keywords: ['bamboo'] } },
  { id: 'tencel', planted: 'steady', curve: steady(5), click: 0.4, cart: 0.1, buy: 0.4, queries: ['tencel fabric', 'tencel for shirts', 'tencel material'] },
  { id: 'hemp', planted: 'tiny', curve: steady(0.6), click: 0.4, cart: 0.1, buy: 0.4, queries: ['hemp fabric'] },
  { id: 'ajrakh', planted: 'steady', curve: steady(9), click: 0.4, cart: 0.1, buy: 0.4, colours: ['indigo'],
    queries: ['ajrakh print', 'ajrakh cotton', 'ajrak fabric', 'ajrakh block print'], assistant: { keywords: ['ajrakh'], patterns: ['ETHNIC'] } },
  { id: 'kalamkari', planted: 'steady', curve: steady(6), click: 0.4, cart: 0.1, buy: 0.4, queries: ['kalamkari print', 'kalamkari cotton fabric', 'kalamkari fabric'] },
  { id: 'cotton linen', planted: 'rising', curve: ramp(5, 14), click: 0.5, cart: 0.15, buy: 0.5,
    queries: ['cotton linen', 'linen cotton blend', 'cotton linen fabric for shirts'], assistant: { materials: ['COTTON', 'LINEN'] } },
  { id: 'linen', planted: 'steady', curve: steady(13), click: 0.5, cart: 0.16, buy: 0.5, queries: ['linen fabric', 'pure linen', 'linen for shirts', 'lenin shirting'], assistant: { materials: ['LINEN'] } },
  { id: 'kanjivaram', planted: 'steady', curve: steady(10), click: 0.75, cart: 0.02, buy: 0.5, colours: ['red', 'green'],
    queries: ['kanjivaram silk', 'kanchipuram saree fabric', 'kanjeevaram silk'], assistant: { materials: ['SILK'], keywords: ['kanjivaram'] } },
  { id: 'chikankari', planted: 'steady', curve: steady(12), click: 0.55, cart: 0.18, buy: 0.5, queries: ['chikankari fabric', 'lucknowi chikan', 'chikankari kurta material'] },
  { id: 'wool', planted: 'rising', curve: ramp(2, 13), click: 0.45, cart: 0.12, buy: 0.4, queries: ['woollen fabric', 'pashmina fabric', 'wool suiting', 'wool material for coat'], assistant: { materials: ['WOOL'] } },
  { id: 'blackout', planted: 'steady', curve: steady(7), click: 0.5, cart: 0.2, buy: 0.5, queries: ['blackout curtain fabric', 'blackout material', 'black out curtain cloth'] },
  { id: 'kurta fabric', planted: 'steady', curve: steady(10), click: 0.5, cart: 0.15, buy: 0.5, queries: ['kurti fabric', 'material for kurtis', 'kurta cloth'], assistant: { usage: ['KURTA'] } },
];

/** Deterministic PRNG so runs are reproducible. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function poisson(rand: () => number, lambda: number): number {
  if (lambda <= 0) return 0;
  const l = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rand();
  } while (p > l);
  return k - 1;
}

/** Monday 00:00 IST of the current week, as a UTC epoch. */
function currentWeekStartIst(now: Date): number {
  const ist = new Date(now.getTime() + 5.5 * 3_600_000);
  const day = (ist.getUTCDay() + 6) % 7;
  const mondayIst = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() - day);
  return mondayIst - 5.5 * 3_600_000;
}

export async function resetSimulated(db: Queryable): Promise<number> {
  // Phase 2's seed also writes synthetic views (for "Trending"); those have no search link and no purchases.
  await db.query(`DELETE FROM product_events WHERE is_synthetic AND (search_event_id IS NOT NULL OR event_type = 'PURCHASE')`);
  const { rowCount } = await db.query(`DELETE FROM search_events WHERE is_synthetic`);
  await db.query(`DELETE FROM search_queries sq WHERE NOT EXISTS (SELECT 1 FROM search_events se WHERE se.query_id = sq.id)`);
  return rowCount ?? 0;
}

interface Found {
  total: number;
  mode: string;
  ids: string[];
}

export async function simulateDemand(opts: { seed?: number; now?: Date } = {}) {
  if (env.NODE_ENV === 'production') throw new Error('Refusing to simulate demand in production.');
  const rand = mulberry32(opts.seed ?? 2026);
  const now = opts.now ?? new Date();
  const thisWeek = currentWeekStartIst(now);
  const elapsed = Math.min(1, (now.getTime() - thisWeek) / (7 * DAY));
  const actor = (i: number) => hmacHex(env.ANALYTICS_HASH_SECRET, `sim:${i}`);
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;

  const cache = new Map<string, Found>();
  const search = async (q: string): Promise<Found> => {
    if (!cache.has(q)) {
      const r = await searchProgressive(pool, productQuerySchema.parse({ q, pageSize: 6 }), null);
      cache.set(q, { total: r.total, mode: r.mode, ids: r.items.map((i) => i.id) });
    }
    return cache.get(q)!;
  };

  const counts = { searches: 0, views: 0, carts: 0, purchases: 0 };
  await withTransaction(async (db) => {
    await resetSimulated(db);
    const insertSearch = async (type: 'KEYWORD' | 'ASSISTANT' | 'IMAGE', who: string, at: Date, raw: string | null, filters: object, total: number) => {
      let queryId: number | null = null;
      if (type === 'KEYWORD' && raw) {
        const { rows } = await db.query<{ id: number }>(
          `INSERT INTO search_queries (normalized_query, first_seen_at, last_seen_at) VALUES ($1, $2, $2)
           ON CONFLICT (normalized_query) DO UPDATE SET first_seen_at = least(search_queries.first_seen_at, EXCLUDED.first_seen_at),
             last_seen_at = greatest(search_queries.last_seen_at, EXCLUDED.last_seen_at) RETURNING id`,
          [normalizeQuery(raw), at],
        );
        queryId = rows[0]!.id;
      }
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO search_events (actor_hash, query_id, raw_query, search_type, filters, result_count, created_at, is_synthetic)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true) RETURNING id`,
        [who, queryId, type === 'KEYWORD' ? raw : null, type, JSON.stringify(filters), total, at],
      );
      counts.searches++;
      return rows[0]!.id;
    };
    const follow = async (who: string, at: Date, searchId: number, source: string, ids: string[], p: { click: number; cart: number; buy: number }) => {
      if (!ids.length || rand() >= p.click) return;
      const productId = pick(ids.slice(0, 3));
      const t = (mins: number) => new Date(Math.min(at.getTime() + mins * 60_000, now.getTime()));
      const ev = (type: string, mins: number) =>
        db.query(
          `INSERT INTO product_events (actor_hash, product_id, variant_id, event_type, source, search_event_id, created_at, is_synthetic)
           VALUES ($1, $2, (SELECT v.id FROM product_variants v WHERE v.product_id = $2 AND v.is_active ORDER BY md5(v.id::text || $7) LIMIT 1), $3, $4, $5, $6, true)`,
          [who, productId, type, source, searchId, t(mins), who],
        );
      await ev('VIEW', 1);
      counts.views++;
      if (rand() >= p.cart) return;
      await ev('CART_ADD', 4);
      counts.carts++;
      if (rand() >= p.buy) return;
      await ev('PURCHASE', 30);
      counts.purchases++;
    };

    for (let w = 0; w < WEEKS; w++) {
      const start = thisWeek - (WEEKS - 1 - w) * 7 * DAY;
      const span = (w === WEEKS - 1 ? elapsed : 1) * 7 * DAY;
      const when = () => new Date(start + rand() * span);
      for (const th of THEMES) {
        const n = poisson(rand, th.curve(w) * (w === WEEKS - 1 ? elapsed : 1));
        for (let i = 0; i < n; i++) {
          const who = actor(Math.floor(rand() * ACTORS));
          const repeats = rand() < 0.3 ? 2 : 1;
          for (let r = 0; r < repeats; r++) {
            const at = when();
            if (th.assistant && rand() < 0.2) {
              const found = await search(th.queries[0]!);
              const relaxed = found.total > 0 && found.mode !== 'any' ? [] : ['keywords'];
              const id = await insertSearch('ASSISTANT', who, at, null, { ...th.assistant, relaxed, extractor: 'simulated' }, found.total);
              await follow(who, at, id, 'ASSISTANT', found.ids, relaxed.length ? { ...th, click: th.click * 0.3 } : th);
            } else {
              let q = pick(th.queries);
              if (th.colours && rand() < 0.3) q = `${pick(th.colours)} ${q}`;
              const found = await search(q);
              const id = await insertSearch('KEYWORD', who, at, q, { matchMode: found.mode }, found.total);
              await follow(who, at, id, 'SEARCH', found.ids, found.mode === 'any' || !found.total ? { ...th, click: th.click * 0.3 } : th);
            }
          }
        }
      }
      // Purchases that didn't start with a search (direct links, collections, repeat buys).
      for (let i = 0, n = poisson(rand, 9 * (w === WEEKS - 1 ? elapsed : 1)); i < n; i++) {
        const found = await search(pick(['cotton fabric', 'cotton fabric', 'floral cotton', 'silk', 'georgette fabric', 'linen fabric', 'polyester', 'curtain']));
        if (!found.ids.length) continue;
        const who = actor(Math.floor(rand() * ACTORS));
        await db.query(
          `INSERT INTO product_events (actor_hash, product_id, variant_id, event_type, source, created_at, is_synthetic)
           VALUES ($1, $2, (SELECT v.id FROM product_variants v WHERE v.product_id = $2 AND v.is_active ORDER BY md5(v.id::text || $4) LIMIT 1), 'PURCHASE', $3, $5, true)`,
          [who, pick(found.ids), pick(['DIRECT', 'DISCOVER', 'CATEGORY']), who, when()],
        );
        counts.purchases++;
      }
      // Photo searches (only detected colours are stored, never the photo).
      for (let i = 0, n = poisson(rand, 14 * (w === WEEKS - 1 ? elapsed : 1)); i < n; i++) {
        const who = actor(Math.floor(rand() * ACTORS));
        const at = when();
        const found = await search(pick(['floral cotton', 'silk', 'georgette', 'linen']));
        const id = await insertSearch('IMAGE', who, at, null, { model: 'simulated', colours: [pick(['RED', 'BLUE', 'GREEN', 'PINK', 'WHITE'])] }, found.total);
        await follow(who, at, id, 'IMAGE_SEARCH', found.ids, { click: 0.45, cart: 0.12, buy: 0.4 });
      }
    }
  });
  return { ...counts, weeks: WEEKS, themes: THEMES.length };
}

if (process.argv[1]?.endsWith('simulate-demand.ts')) {
  const run = process.argv.includes('--reset')
    ? withTransaction((db) => resetSimulated(db)).then((n) => `Deleted ${n} simulated searches (and their simulated clicks and purchases).`)
    : simulateDemand().then((r) => `Simulated ${r.searches} searches, ${r.views} product views, ${r.carts} cart adds and ${r.purchases} purchases over ${r.weeks} weeks (all flagged is_synthetic). Now run the demand job: Admin > Demand > Recompute, or wait for the AI service's hourly run.`);
  run
    .then(async (msg) => {
      await refreshPopularity(); // simulated views/carts feed the popular sort and trending
      console.log(msg);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(() => closePool());
}
