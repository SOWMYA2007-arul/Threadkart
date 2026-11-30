import { createServer, type IncomingMessage, type Server } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProductListResponse } from '@threadkart/shared';
import { pool } from '../src/db/pool.js';
import { fuseRanks, resetVisualTextSearch, visualWeightFor } from '../src/modules/catalogue/hybrid-search.js';
import { seed } from '../scripts/seed.js';
import { app } from './helpers.js';

/**
 * Option 2A: keyword search fused with visual (CLIP text-to-image) matches.
 * The Python service is replaced by an HTTP stub that answers /v1/text-search with product ids chosen
 * by each test, so this checks the Node side: fusion order, filters, paging, facets, analytics and the
 * fallback when the AI service fails. The text embedding itself is tested in ai-service/tests.
 */
let server: Server | null = null;
let visual: string[] = [];
let understood: Record<string, unknown> | undefined;
let failWith: number | null = null;
const calls: { path: string; token: string | undefined; body: unknown }[] = [];

const read = (req: IncomingMessage) => new Promise<string>((ok) => { const c: Buffer[] = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c).toString())); });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const raw = await read(req);
    calls.push({ path: req.url ?? '', token: req.headers['x-service-token'] as string | undefined, body: raw ? JSON.parse(raw) : null });
    if (failWith) return void res.writeHead(failWith, { 'content-type': 'application/json' }).end('{}');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ model: 'stub', results: visual.map((productId, i) => ({ productId, imageId: productId, score: 0.3 - i * 0.001 })), understood, tookMs: 1 }));
  });
  await new Promise<void>((ok) => server!.listen(18765, '127.0.0.1', ok));
});
afterAll(() => new Promise<void>((ok) => (server ? server.close(() => ok()) : ok())));
beforeEach(async () => {
  calls.length = 0;
  visual = [];
  understood = undefined;
  failWith = null;
  resetVisualTextSearch();
  await seed({ syntheticEvents: false });
});

const list = (query: Record<string, string | number>) => request(app).get('/api/v1/products').query(query);
const body = (res: request.Response) => res.body as ProductListResponse;
const ids = (res: request.Response) => body(res).items.map((i) => i.id);

async function products(where = 'TRUE', n = 50): Promise<{ id: string; category: string; material: string }[]> {
  const { rows } = await pool.query(
    `SELECT p.id, c.slug AS category, p.material FROM products p JOIN categories c ON c.id = p.category_id WHERE p.status = 'ACTIVE' AND ${where} ORDER BY p.name LIMIT $1`,
    [n],
  );
  return rows;
}

describe('rank fusion', () => {
  it('lifts products both lists agree on and keeps ties in keyword-then-visual order', () => {
    expect(fuseRanks(['a', 'b', 'c'], ['c', 'x'], 1)).toEqual(['c', 'a', 'b', 'x']);
    expect(fuseRanks([], ['x', 'y'], 1)).toEqual(['x', 'y']);
    expect(fuseRanks(['a', 'b'], [], 0.5)).toEqual(['a', 'b']);
    expect(fuseRanks(['a'], ['a'], 1)).toEqual(['a']); // never duplicated
  });

  it('at weight 0.5 the best visual-only product ranks after ~60 keyword matches', () => {
    const keyword = Array.from({ length: 70 }, (_, i) => `k${i}`);
    const fused = fuseRanks(keyword, ['v'], 0.5);
    expect(fused.indexOf('v')).toBeGreaterThanOrEqual(59);
    expect(fused.indexOf('v')).toBeLessThanOrEqual(62);
  });

  it('gives the visual side equal weight unless keywords found exact matches', () => {
    expect(visualWeightFor('exact', 5)).toBe(0.5);
    expect(visualWeightFor('fuzzy', 5)).toBe(1);
    expect(visualWeightFor('any', 5)).toBe(1);
    expect(visualWeightFor('exact', 0)).toBe(1);
  });
});

describe('hybrid text search', () => {
  it('finds products by how they look when no listing contains the words', async () => {
    const want = (await products('TRUE', 5)).map((p) => p.id);
    visual = want;
    const res = await list({ q: 'qqzz shimmery thing', pageSize: 24 }).expect(200);
    expect(ids(res)).toEqual(want);
    expect(body(res).total).toBe(5);
    expect(body(res).visualMatches).toBe(5);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ path: '/v1/text-search', token: 'test-ai-service-token-at-least-32-chars', body: { q: 'qqzz shimmery thing', limit: 24 } });
  });

  it('keeps exact keyword matches first and re-orders them by visual agreement', async () => {
    const keywordOnly = ids(await list({ q: 'tussar', pageSize: 48 }).expect(200)); // stub: no visual matches
    resetVisualTextSearch();
    expect(keywordOnly.length).toBeGreaterThan(5);
    expect(keywordOnly.length).toBeLessThan(48); // the whole keyword result fits on one page
    const outsider = (await products(`p.search_tsv @@ to_tsquery('english', 'tussar') = false`, 1))[0]!.id;
    visual = [keywordOnly[4]!, outsider];
    const res = body(await list({ q: 'tussar', pageSize: 48 }).expect(200));
    const got = res.items.map((i) => i.id);
    expect(got[0]).toBe(keywordOnly[4]); // found by both: promoted to the top
    expect(new Set(got.slice(0, keywordOnly.length))).toEqual(new Set(keywordOnly)); // every keyword match comes first
    expect(got.indexOf(outsider)).toBe(keywordOnly.length); // the visual-only product follows them
    expect(res.total).toBe(keywordOnly.length + 1);
    expect(res.visualMatches).toBe(1);
    expect(res.matchMode).toBe('exact');
  });

  it('applies the category and filters to visual matches too', async () => {
    const silk = (await products(`c.slug LIKE 'silk-%'`, 3)).map((p) => p.id);
    const other = (await products(`c.slug NOT LIKE 'silk%'`, 3)).map((p) => p.id);
    visual = [...other, ...silk];
    const res = body(await list({ q: 'qqzz shimmery thing', category: 'silk', pageSize: 48 }).expect(200));
    expect(new Set(res.items.map((i) => i.id))).toEqual(new Set(silk));
    expect(res.items.every((i) => i.category.slug.startsWith('silk'))).toBe(true);

    const { rows } = await pool.query<{ id: string }>(
      `SELECT p.id FROM products p WHERE p.status = 'ACTIVE' AND NOT EXISTS (
         SELECT 1 FROM product_variants v JOIN inventory i ON i.variant_id = v.id WHERE v.product_id = p.id AND v.is_active AND i.quantity_on_hand - i.quantity_reserved > 0) LIMIT 1`,
    );
    if (rows[0]) {
      resetVisualTextSearch();
      visual = [rows[0].id, ...silk];
      const stocked = body(await list({ q: 'qqzz shimmery thing', inStock: 'true', pageSize: 48 }).expect(200));
      expect(stocked.items.map((i) => i.id)).not.toContain(rows[0].id);
    }
  });

  it('pages through the fused list without overlap', async () => {
    visual = (await products('TRUE', 30)).map((p) => p.id);
    const p1 = body(await list({ q: 'qqzz shimmery thing', pageSize: 12, page: 1 }).expect(200));
    const p2 = body(await list({ q: 'qqzz shimmery thing', pageSize: 12, page: 2 }).expect(200));
    expect(p1.total).toBe(30);
    expect(p1.pageCount).toBe(3);
    expect(p2.items.some((i) => p1.items.some((j) => j.id === i.id))).toBe(false);
    expect(calls).toHaveLength(1); // the visual result is cached across pages
  });

  it('counts visual-only products in the facets', async () => {
    const picked = await products(`p.material = 'LINEN'`, 2);
    visual = picked.map((p) => p.id);
    const res = body(await list({ q: 'qqzz shimmery thing' }).expect(200));
    expect(res.facets.materials.find((m) => m.value === 'LINEN')?.count).toBe(picked.length);
  });

  it('records visual-only matches in the search analytics', async () => {
    visual = (await products('TRUE', 3)).map((p) => p.id);
    const res = body(await list({ q: 'qqzz shimmery thing' }).expect(200));
    const { rows } = await pool.query('SELECT result_count, filters FROM search_events WHERE id = $1', [res.searchEventId]);
    expect(rows[0].result_count).toBe(3);
    expect(rows[0].filters).toMatchObject({ matchMode: 'exact', visualMatches: 3 });
  });

  it('falls back to keyword results when the AI service fails, then stops asking for a while', async () => {
    const keywordOnly = body(await list({ q: 'silk', pageSize: 48 }).expect(200)); // stub returns no visual matches
    resetVisualTextSearch();
    calls.length = 0;
    failWith = 500;
    const res = body(await list({ q: 'silk', pageSize: 48 }).expect(200));
    expect(res.items.map((i) => i.id)).toEqual(keywordOnly.items.map((i) => i.id));
    expect(res.total).toBe(keywordOnly.total);
    expect(res.visualMatches).toBe(0);
    await list({ q: 'cotton' }).expect(200);
    expect(calls).toHaveLength(1); // back-off: the second search did not call the AI service
  });

  it('re-ranks by the kind of garment the words name (Option 2C), and can be switched off', async () => {
    // Visual order: three non-dresses first, then two dresses. The words match no listing, so the first-stage
    // order is the visual order; the (stubbed) AI understood "dress", so re-ranking must lift the dresses.
    const others = (await products(`c.slug NOT IN ('dresses')`, 3)).map((p) => p.id);
    const dresses = (await products(`c.slug = 'dresses'`, 2)).map((p) => p.id);
    expect(dresses).toHaveLength(2);
    visual = [...others, ...dresses];
    understood = { colours: [], patterns: [], excludeColours: [], excludePatterns: [], garments: ['DRESS'], fabric: false };
    const got = ids(await list({ q: 'qqzz zzqq' }).expect(200));
    expect(new Set(got.slice(0, 2))).toEqual(new Set(dresses));
    expect(new Set(got)).toEqual(new Set(visual)); // same products, new order

    const { hybridSearch } = await import('../src/modules/catalogue/hybrid-search.js');
    const { productQuerySchema } = await import('@threadkart/shared');
    const off = await hybridSearch(pool, productQuerySchema.parse({ q: 'qqzz zzqq' }), null, { rerank: false });
    expect(off.items.map((i) => i.id)).toEqual(visual); // first-stage (visual) order kept
  });

  it('keeps the fused order when the words name no garment, colour or pattern', async () => {
    visual = (await products('TRUE', 5)).map((p) => p.id);
    understood = { colours: [], patterns: [], excludeColours: [], excludePatterns: [], garments: [], fabric: false };
    expect(ids(await list({ q: 'qqzz shimmery thing' }).expect(200))).toEqual(visual);
  });

  describe('a colour in the words is a filter (Option 2D)', () => {
    const wordsSay = (colours: string[]) => ({ colours, patterns: [], excludeColours: [], excludePatterns: [], garments: [], fabric: false });
    /** Products with photos per colour: one whose main (first) photo is NOT red but which also comes in red, plus non-red ones. */
    async function setup() {
      const { rows } = await pool.query<{ product_id: string; red_url: string }>(
        `SELECT pi.product_id, (array_agg(pi.url ORDER BY pi.sort_order, pi.id) FILTER (WHERE v.colour_family = 'RED'))[1] AS red_url
           FROM product_images pi JOIN product_variants v ON v.id = pi.variant_id JOIN products p ON p.id = pi.product_id
          WHERE p.status = 'ACTIVE' AND v.is_active
          GROUP BY pi.product_id
         HAVING bool_or(v.colour_family = 'RED') AND (array_agg(v.colour_family ORDER BY pi.sort_order, pi.id))[1] <> 'RED'
          LIMIT 1`,
      );
      const multi = rows[0]!;
      const notRed = (await pool.query<{ id: string }>(
        `SELECT p.id FROM products p WHERE p.status = 'ACTIVE' AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.colour_family = 'RED') ORDER BY p.id LIMIT 3`,
      )).rows.map((r) => r.id);
      return { multi, notRed };
    }

    it('keeps only products that come in that colour, and shows their photo in it', async () => {
      const { multi, notRed } = await setup();
      visual = [notRed[0]!, multi.product_id, notRed[1]!];
      understood = wordsSay(['RED']);
      const res = body(await list({ q: 'qqzz zzqq' }).expect(200));
      expect(res.items.map((i) => i.id)).toEqual([multi.product_id]);
      expect(res.colourFilter).toEqual({ colours: ['RED'], relaxed: false });
      expect(res.items[0]!.image?.url).toBe(multi.red_url); // the red variant's photo, not the main one
    });

    it('shows all colours when asked, when the shopper chose colours, or when nothing comes in the colour', async () => {
      const { multi, notRed } = await setup();
      visual = [notRed[0]!, multi.product_id, notRed[1]!];
      understood = wordsSay(['RED']);
      const all = body(await list({ q: 'qqzz zzqq', anyColour: 'true' }).expect(200));
      expect(new Set(all.items.map((i) => i.id))).toEqual(new Set(visual));
      expect(all.colourFilter).toBeNull();

      const own = body(await list({ q: 'qqzz zzqq', colour: 'BLUE,RED,GREEN,BLACK,WHITE,PINK,YELLOW,BEIGE,GREY,BROWN,ORANGE,PURPLE,GOLD,MULTI' }).expect(200));
      expect(own.colourFilter).toBeNull(); // the Colour filter decides, not the words

      visual = notRed;
      const none = body(await list({ q: 'qqzz zzqq zz' }).expect(200));
      expect(new Set(none.items.map((i) => i.id))).toEqual(new Set(notRed));
      expect(none.colourFilter).toEqual({ colours: ['RED'], relaxed: true });
    });

    it('can be switched off (the 2A behaviour)', async () => {
      const { multi, notRed } = await setup();
      visual = [notRed[0]!, multi.product_id];
      understood = wordsSay(['RED']);
      const { hybridSearch } = await import('../src/modules/catalogue/hybrid-search.js');
      const { productQuerySchema } = await import('@threadkart/shared');
      const off = await hybridSearch(pool, productQuerySchema.parse({ q: 'qqzz zzqq' }), null, { colourFilter: false, rerank: false });
      expect(off.items.map((i) => i.id)).toEqual(visual);
      expect(off.colourFilter).toBeNull();
    });
  });

  it('does not use visual matching for non-relevance sorts or browsing without text', async () => {
    visual = (await products('TRUE', 3)).map((p) => p.id);
    await list({ q: 'silk', sort: 'price_asc' }).expect(200);
    await list({ category: 'silk' }).expect(200);
    expect(calls).toHaveLength(0);
  });

  it('writes nothing except the usual search analytics', async () => {
    visual = (await products('TRUE', 3)).map((p) => p.id);
    const count = async () => (await pool.query(`SELECT (SELECT count(*) FROM products)::int AS p, (SELECT count(*) FROM product_images)::int AS i, (SELECT count(*) FROM product_variants)::int AS v`)).rows[0];
    const before = await count();
    await list({ q: 'qqzz shimmery thing' }).expect(200);
    expect(await count()).toEqual(before);
  });
});
