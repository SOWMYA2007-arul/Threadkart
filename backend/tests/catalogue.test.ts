import { refreshPopularity } from '../src/lib/popularity.js';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ProductCard, ProductListResponse } from '@threadkart/shared';
import { pool } from '../src/db/pool.js';
import { hmacHex } from '../src/lib/crypto.js';
import { seed } from '../scripts/seed.js';
import { app, parseCookies, registerCustomer } from './helpers.js';

const list = (query: Record<string, string | number>, cookie?: string) => {
  const r = request(app).get('/api/v1/products').query(query);
  return cookie ? r.set('Cookie', cookie) : r;
};
const body = (res: request.Response) => res.body as ProductListResponse;

let TOTAL = 0;
beforeEach(async () => {
  const r = await seed({ syntheticEvents: true });
  TOTAL = r.products;
});

describe('categories', () => {
  it('returns a nested tree whose counts add up to the catalogue', async () => {
    const res = await request(app).get('/api/v1/categories').expect(200);
    const cats = res.body.categories as { slug: string; productCount: number; children: { slug: string }[] }[];
    expect(cats.reduce((s, c) => s + c.productCount, 0)).toBe(TOTAL);
    expect(cats.find((c) => c.slug === 'silk')!.children.map((c) => c.slug)).toEqual(expect.arrayContaining(['silk-banarasi', 'silk-tussar']));
  });
});

describe('listing, filters and sorting', () => {
  it('paginates without overlap', async () => {
    const p1 = body(await list({ pageSize: 24, sort: 'newest' }).expect(200));
    const p2 = body(await list({ pageSize: 24, sort: 'newest', page: 2 }).expect(200));
    expect(p1.total).toBe(TOTAL);
    expect(p1.pageCount).toBe(Math.ceil(TOTAL / 24));
    const ids1 = new Set(p1.items.map((i) => i.id));
    expect(p2.items.some((i) => ids1.has(i.id))).toBe(false);
    const dates = p1.items.map((i) => i.publishedAt);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it('includes the whole subtree for a parent category, with breadcrumb', async () => {
    const res = body(await list({ category: 'silk', pageSize: 48 }).expect(200));
    expect(res.total).toBeGreaterThan(10);
    expect(new Set(res.items.map((i) => i.category.slug))).toEqual(new Set(['silk-banarasi', 'silk-tussar', 'silk-chanderi']));
    expect(res.category?.breadcrumb).toEqual([{ slug: 'silk', name: 'Silk' }]);
  });

  it('applies material, colour, price, stock, channel and MOQ filters together', async () => {
    const res = body(await list({ material: 'cotton', colour: 'blue,green', priceMin: 100, priceMax: 400, inStock: 'true', channel: 'wholesale', moqMax: 1, pageSize: 48 }).expect(200));
    expect(res.total).toBeGreaterThan(0);
    for (const i of res.items) {
      expect(i.material).toBe('COTTON');
      expect(i.priceMin).toBeGreaterThanOrEqual(100);
      expect(i.priceMin).toBeLessThanOrEqual(400);
      expect(i.available).toBeGreaterThan(0);
      expect(i.wholesale).toBe(true);
      expect(i.moqMin).toBeLessThanOrEqual(1);
    }
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM product_variants WHERE product_id = ANY($1) AND colour_family IN ('BLUE','GREEN')`,
      [res.items.map((i) => i.id)],
    );
    expect(rows[0].n).toBeGreaterThanOrEqual(res.items.length);
  });

  it('filters by GSM and width', async () => {
    const res = body(await list({ gsmMin: 250, widthMin: 54, pageSize: 48 }).expect(200));
    expect(res.total).toBeGreaterThan(0);
    expect(res.items.every((i) => (i.gsm ?? 0) >= 250)).toBe(true);
  });

  it('sorts by price both ways', async () => {
    const asc = body(await list({ sort: 'price_asc', pageSize: 20 })).items.map((i) => i.priceMin);
    const desc = body(await list({ sort: 'price_desc', pageSize: 20 })).items.map((i) => i.priceMin);
    expect(asc).toEqual([...asc].sort((a, b) => a - b));
    expect(desc).toEqual([...desc].sort((a, b) => b - a));
  });

  it('returns facets for refining results', async () => {
    const f = body(await list({ category: 'cotton' })).facets;
    expect(f.materials.map((m) => m.value)).toContain('COTTON');
    expect(f.colours.length).toBeGreaterThan(3);
    expect(f.price!.min).toBeLessThan(f.price!.max);
    expect(f.widths.length).toBeGreaterThan(0);
  });

  it('rejects invalid filters and unknown categories', async () => {
    expect((await list({ material: 'plastic' })).status).toBe(400);
    expect((await list({ pageSize: 500 })).status).toBe(400);
    expect((await list({ category: 'not-a-category' })).status).toBe(404);
  });

  it('hides draft products and products of suspended sellers everywhere', async () => {
    const all = body(await list({ pageSize: 48, sort: 'newest' }));
    const [draft, ofSeller] = [all.items[0]!, all.items.find((i) => i.seller.slug === 'malwa') ?? all.items[1]!];
    await pool.query(`UPDATE products SET status = 'DRAFT' WHERE id = $1`, [draft.id]);
    await pool.query(`UPDATE sellers SET status = 'SUSPENDED' WHERE slug = $1`, [ofSeller.seller.slug]);
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM products p JOIN sellers s ON s.id = p.seller_id WHERE s.slug = $1 AND p.id <> $2`, [ofSeller.seller.slug, draft.id]);

    const after = body(await list({ pageSize: 1 }));
    expect(after.total).toBe(TOTAL - 1 - rows[0].n);
    expect((await request(app).get(`/api/v1/products/${draft.id}`)).status).toBe(404);
    expect((await request(app).get(`/api/v1/products/${ofSeller.id}`)).status).toBe(404);
  });
});

describe('search', () => {
  it('understands Indian spelling variants and textile synonyms', async () => {
    const banarasi = body(await list({ q: 'banarsi silk' }));
    expect(banarasi.matchMode).toBe('exact');
    expect(banarasi.items[0]!.name).toMatch(/Banarasi/);

    const kanji = body(await list({ q: 'kanjeevaram saree' }));
    expect(kanji.items.every((i) => /Kanjivaram/.test(i.name))).toBe(true);

    const floral = body(await list({ q: 'flower cotton', pageSize: 48 }));
    expect(floral.items.every((i) => i.material === 'COTTON' || /cotton/i.test(i.name))).toBe(true);
  });

  it('falls back to typo-tolerant matching and says so', async () => {
    const res = body(await list({ q: 'linnen' }));
    expect(res.matchMode).toBe('fuzzy');
    expect(res.items[0]!.name).toMatch(/Linen/);
  });

  it('returns nothing (not everything) for nonsense, and records it as unmet demand', async () => {
    const res = body(await list({ q: 'zzqxv' }).expect(200));
    expect(res.total).toBe(0);
    const { rows } = await pool.query(
      `SELECT se.result_count, sq.normalized_query FROM search_events se JOIN search_queries sq ON sq.id = se.query_id`,
    );
    expect(rows).toEqual([{ result_count: 0, normalized_query: 'zzqxv' }]);
  });

  it('treats SQL in the query as plain text', async () => {
    const res = await list({ q: "silk'; DROP TABLE products; --" });
    expect(res.status).toBe(200);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM products');
    expect(rows[0].n).toBe(TOTAL);
  });
});

describe('privacy-preserving search analytics', () => {
  it('stores only an HMAC actor hash, deduplicates repeats and skips later pages', async () => {
    const first = await list({ q: 'Linen  Shirting!' });
    const sid = parseCookies(first).tk_sid!;
    expect(sid.attrs).toMatchObject({ httponly: true, path: '/api' });
    const cookie = `tk_sid=${sid.value}`;

    const again = await list({ q: 'linen shirting', material: 'linen' }, cookie);
    expect(body(again).searchEventId).toBe(body(first).searchEventId); // same person, same search, within 30 min
    await list({ q: 'linen shirting', page: 2 }, cookie);
    await list({ q: 'linen shirting' }); // a different anonymous visitor

    const { rows } = await pool.query('SELECT actor_hash, raw_query FROM search_events ORDER BY id');
    expect(rows).toHaveLength(2);
    expect(rows[0].actor_hash).toBe(hmacHex('test-analytics-secret-at-least-32-characters', `s:${sid.value}`));
    expect(rows[0].actor_hash).not.toBe(rows[1].actor_hash);
    const cols = await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'search_events'`);
    expect(cols.rows.map((c) => c.column_name)).not.toContain('user_id');
  });

  it('hashes signed-in shoppers by user id', async () => {
    const s = await registerCustomer();
    await request(app).get('/api/v1/products').query({ q: 'tussar' }).set('Authorization', `Bearer ${s.accessToken}`);
    const { rows } = await pool.query('SELECT actor_hash FROM search_events');
    expect(rows[0].actor_hash).toBe(hmacHex('test-analytics-secret-at-least-32-characters', `u:${s.userId}`));
  });

  it('attributes product views to a search only for the same visitor', async () => {
    const search = await list({ q: 'block print' });
    const cookie = `tk_sid=${parseCookies(search).tk_sid!.value}`;
    const { searchEventId, items } = body(search);
    const productId = items[0]!.id;

    await request(app).post('/api/v1/events/product').set('Cookie', cookie)
      .send({ productId, type: 'VIEW', source: 'SEARCH', searchEventId }).expect(202);
    await request(app).post('/api/v1/events/product') // another visitor reusing the id
      .send({ productId, type: 'VIEW', source: 'SEARCH', searchEventId }).expect(202);

    const { rows } = await pool.query(`SELECT search_event_id FROM product_events WHERE NOT is_synthetic ORDER BY id`);
    expect(rows.map((r) => r.search_event_id)).toEqual([searchEventId, null]);
    expect((await request(app).post('/api/v1/events/product').send({ productId: '00000000-0000-4000-8000-000000000000', type: 'VIEW' })).status).toBe(404);
    expect((await request(app).post('/api/v1/events/product').send({ productId, type: 'PURCHASE' })).status).toBe(400);
  });
});

describe('product detail and compare', () => {
  it('returns variants with stock and sorted wholesale tiers, fibres and breadcrumb', async () => {
    const { rows } = await pool.query(`SELECT p.id FROM products p JOIN product_variants v ON v.product_id = p.id JOIN price_tiers t ON t.variant_id = v.id LIMIT 1`);
    const res = await request(app).get(`/api/v1/products/${rows[0].id}`).expect(200);
    const p = res.body.product;
    expect(p.fibres.reduce((s: number, f: { percentage: number }) => s + f.percentage, 0)).toBe(100);
    expect(p.category.breadcrumb.length).toBeGreaterThanOrEqual(1);
    const tiers = p.variants.find((v: { tiers: unknown[] }) => v.tiers.length).tiers;
    expect(tiers.map((t: { minQuantity: number }) => t.minQuantity)).toEqual([...tiers.map((t: { minQuantity: number }) => t.minQuantity)].sort((a, b) => a - b));
    expect(p.variants[0].isDefault).toBe(true);
    expect((await request(app).get('/api/v1/products/not-a-uuid')).status).toBe(404);
  });

  it('compares up to four products', async () => {
    const ids = body(await list({ pageSize: 5 })).items.map((i: ProductCard) => i.id);
    const res = await request(app).get('/api/v1/products/compare').query({ ids: ids.slice(0, 3).join(',') }).expect(200);
    expect(res.body.products).toHaveLength(3);
    expect((await request(app).get('/api/v1/products/compare').query({ ids: ids.join(',') })).status).toBe(400);
  });
});

describe('discover (non-personalised)', () => {
  it('builds rails from marketplace-wide rules and respects collection windows', async () => {
    const res = await request(app).get('/api/v1/discover').query({ exclude: 'cotton,silk' }).expect(200);
    const d = res.body;

    // New arrivals: last 30 days, at most 2 per top-level category
    const tops = await pool.query(`SELECT p.id, coalesce(pc.slug, c.slug) AS top FROM products p JOIN categories c ON c.id = p.category_id LEFT JOIN categories pc ON pc.id = c.parent_id WHERE p.id = ANY($1)`, [d.newArrivals.map((p: ProductCard) => p.id)]);
    const perTop = tops.rows.reduce((m: Record<string, number>, r) => ({ ...m, [r.top]: (m[r.top] ?? 0) + 1 }), {});
    expect(Math.max(...Object.values(perTop) as number[])).toBeLessThanOrEqual(2);
    expect(d.newArrivals.every((p: ProductCard) => Date.now() - Date.parse(p.publishedAt) <= 31 * 86_400_000)).toBe(true);

    // Only synthetic events exist in the seed: trending is shown but flagged as not real
    expect(d.trending.length).toBeGreaterThan(0);
    expect(d.trendingIsReal).toBe(false);

    // Out-of-season collection is hidden; in-window ones are shown
    const slugs = d.collections.map((c: { slug: string }) => c.slug);
    expect(slugs).toEqual(expect.arrayContaining(['wedding-season', 'winter-layers', 'handloom-heroes']));
    expect(slugs).not.toContain('summer-breathables');
    expect((await request(app).get('/api/v1/collections/summer-breathables')).status).toBe(404);
    expect((await request(app).get('/api/v1/collections/handloom-heroes')).body.collection.products.length).toBeGreaterThan(0);

    // Spotlight honours the exclusion list
    expect(['cotton', 'silk']).not.toContain(d.spotlight.category.slug);
  });

  it('reports real trending once enough genuine shoppers interact', async () => {
    await pool.query('DELETE FROM product_events');
    const ids = body(await list({ pageSize: 4 })).items.map((i) => i.id);
    for (const id of ids) {
      for (let a = 0; a < 3; a++) {
        await pool.query(`INSERT INTO product_events (actor_hash, product_id, event_type) VALUES ($1, $2, 'VIEW')`, [`${'a'.repeat(63)}${a}`, id]);
      }
    }
    // Trending reads the precomputed view, which the server refreshes every few minutes.
    expect((await request(app).get('/api/v1/discover')).body.trendingIsReal).toBe(false);
    await refreshPopularity();
    const d = (await request(app).get('/api/v1/discover')).body;
    expect(d.trendingIsReal).toBe(true);
    expect(d.trending.map((p: ProductCard) => p.id).sort()).toEqual([...ids].sort());
  });
});
