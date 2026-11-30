import { createServer, type IncomingMessage, type Server } from 'node:http';
import { resolve } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { seed } from '../scripts/seed.js';
import { app } from './helpers.js';

/**
 * The Python service is replaced by a small HTTP stub that records what Node sends and replies with
 * product ids chosen by the test. This checks the Node side (validation, privacy, hydration, filters,
 * failure handling); the embedding and vector search themselves are tested in ai-service/tests.
 */
const fx = (f: string) => resolve(import.meta.dirname, 'fixtures', f);
let server: Server | null = null;
let indexed = 100_000;
let reply: (() => { status: number; body: unknown }) | null = null;
const calls: { path: string; token: string | undefined; body: Buffer }[] = [];

const read = (req: IncomingMessage) => new Promise<Buffer>((ok) => { const c: Buffer[] = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); });

async function startStub() {
  server = createServer(async (req, res) => {
    const body = await read(req);
    const own = reply?.();
    if (req.url === '/v1/image-search/status' && !(own?.body && typeof own.body === 'object' && 'indexedImages' in own.body)) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ indexedImages: indexed }));
      return;
    }
    calls.push({ path: req.url ?? '', token: req.headers['x-service-token'] as string | undefined, body });
    const r = reply?.() ?? { status: 500, body: {} };
    res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(r.body));
  });
  await new Promise<void>((ok) => server!.listen(18765, '127.0.0.1', ok));
}
const stopStub = () => new Promise<void>((ok) => (server ? server.close(() => ok()) : ok()));

beforeAll(startStub);
afterAll(stopStub);
beforeEach(async () => {
  calls.length = 0;
  reply = null;
  indexed = 100_000;
  await seed({ syntheticEvents: false });
});

async function sample(n: number) {
  const { rows } = await pool.query(
    `SELECT p.id, c.slug AS category, (SELECT id FROM product_images WHERE product_id = p.id ORDER BY sort_order LIMIT 1) AS image_id
       FROM products p JOIN categories c ON c.id = p.category_id WHERE p.status = 'ACTIVE' ORDER BY p.name LIMIT $1`,
    [n],
  );
  return rows as { id: string; category: string; image_id: string }[];
}

const aiBody = (results: { productId: string; imageId: string; score: number }[]) => ({
  model: 'fabric-descriptor-v1', degraded: true, lowConfidence: false, tookMs: 42, results,
  queryColours: [{ hex: '#2E3A87', share: 0.7, family: 'BLUE', lab: [26, 18, -45] }],
});

describe('POST /ai/image-search', () => {
  it('validates and strips the photo before the AI service sees it, then returns live product cards in rank order', async () => {
    const [a, b, hidden] = await sample(3);
    await pool.query(`UPDATE products SET status = 'ARCHIVED' WHERE id = $1`, [hidden!.id]);
    reply = () => ({ status: 200, body: aiBody([
      { productId: b!.id, imageId: b!.image_id, score: 0.91 },
      { productId: hidden!.id, imageId: hidden!.image_id, score: 0.9 },
      { productId: a!.id, imageId: a!.image_id, score: 0.8 },
      { productId: '00000000-0000-4000-8000-000000000000', imageId: 'x', score: 0.7 },
    ]) });
    const res = await request(app).post('/api/v1/ai/image-search').attach('file', fx('fabric-with-gps.jpg'));
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.results.map((r: { product: { id: string } }) => r.product.id)).toEqual([b!.id, a!.id]);
    expect(res.body.results[0]).toMatchObject({ score: 0.91, matchedImage: expect.stringMatching(/^\/media\//) });
    expect(res.body).toMatchObject({ degraded: true, model: 'fabric-descriptor-v1', queryColours: [{ hex: '#2E3A87', share: 0.7, family: 'BLUE' }] });
    expect(res.body.queryColours[0].lab).toBeUndefined();
    expect(res.body.fallback).toBeNull(); // real matches: no colour fallback

    expect(calls).toHaveLength(1);
    expect(calls[0]!.path).toBe('/v1/image-search');
    expect(calls[0]!.token).toBe('test-ai-service-token-at-least-32-chars');
    expect(calls[0]!.body.includes(Buffer.from('PhoneMaker'))).toBe(false); // EXIF stripped before leaving Node
    expect(calls[0]!.body.includes(Buffer.from('fabric-with-gps'))).toBe(false); // original file name not forwarded

    const ev = await pool.query(`SELECT search_type, raw_query, query_id, filters, result_count FROM search_events`);
    expect(ev.rows).toEqual([{ search_type: 'IMAGE', raw_query: null, query_id: null, filters: { colours: ['BLUE'], model: 'fabric-descriptor-v1' }, result_count: 2 }]);
  });

  it('applies category, price and stock filters to the matches', async () => {
    const rows = await sample(6);
    const pick = rows[0]!;
    await pool.query(`UPDATE inventory SET quantity_on_hand = 0, quantity_reserved = 0 WHERE variant_id IN (SELECT id FROM product_variants WHERE product_id = $1)`, [rows[1]!.id]);
    reply = () => ({ status: 200, body: aiBody(rows.map((r, i) => ({ productId: r.id, imageId: r.image_id, score: 0.9 - i / 100 }))) });
    const byCat = await request(app).post('/api/v1/ai/image-search').field('category', pick.category).attach('file', fx('fabric.png'));
    expect(byCat.body.results.every((r: { product: { category: { slug: string } } }) => r.product.category.slug === pick.category)).toBe(true);
    const inStock = await request(app).post('/api/v1/ai/image-search').field('inStock', 'true').attach('file', fx('fabric.png'));
    expect(inStock.body.results.map((r: { product: { id: string } }) => r.product.id)).not.toContain(rows[1]!.id);
    const cheap = await request(app).post('/api/v1/ai/image-search').field('maxPrice', '1').attach('file', fx('fabric.png'));
    expect(cheap.body.results).toEqual([]);
    expect((await request(app).post('/api/v1/ai/image-search').field('category', '../etc').attach('file', fx('fabric.png'))).status).toBe(400);
  });

  it('never shows an empty page: while photos are still being indexed it shows products in the photo’s colours', async () => {
    indexed = 3;
    reply = () => ({ status: 200, body: aiBody([]) });
    const res = await request(app).post('/api/v1/ai/image-search').attach('file', fx('fabric.png'));
    expect(res.status).toBe(200);
    expect(res.body.fallback).toEqual({ reason: 'INDEXING', colours: ['BLUE'] });
    expect(res.body.index.indexed).toBe(3);
    expect(res.body.index.total).toBeGreaterThan(3);
    expect(res.body.results.length).toBeGreaterThan(0);
    const ids = res.body.results.map((r: { product: { id: string } }) => r.product.id);
    const blue = await pool.query(`SELECT count(DISTINCT product_id)::int AS n FROM product_variants WHERE product_id = ANY($1::uuid[]) AND colour_family = 'BLUE'`, [ids]);
    expect(blue.rows[0].n).toBe(ids.length);

  });

  it('rejects non-images and tiny images without calling the AI service', async () => {
    expect((await request(app).post('/api/v1/ai/image-search').attach('file', fx('fake-image.jpg'))).status).toBe(415);
    expect((await request(app).post('/api/v1/ai/image-search').attach('file', fx('document.pdf'))).status).toBe(415);
    expect((await request(app).post('/api/v1/ai/image-search')).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('turns AI failures into a friendly 503 and a 400 for unreadable images', async () => {
    reply = () => ({ status: 500, body: {} });
    const down = await request(app).post('/api/v1/ai/image-search').attach('file', fx('fabric.png'));
    expect(down.status).toBe(503);
    expect(down.body.error).toMatchObject({ code: 'AI_UNAVAILABLE', message: 'Photo search is temporarily unavailable. Try a text search or browse by colour.' });
    reply = () => ({ status: 400, body: { detail: 'Could not read the image' } });
    expect((await request(app).post('/api/v1/ai/image-search').attach('file', fx('fabric.png'))).status).toBe(400);

    await stopStub();
    try {
      const unreachable = await request(app).post('/api/v1/ai/image-search').attach('file', fx('fabric.png'));
      expect(unreachable.status).toBe(503);
      expect((await request(app).get('/api/v1/ai/image-search/status')).body).toEqual({ available: false });
    } finally {
      await startStub();
    }
    reply = () => ({ status: 200, body: { model: 'clip-vit-b-32-laion2b', degraded: false, indexedImages: 386, degradedReason: 'secret detail' } });
    expect((await request(app).get('/api/v1/ai/image-search/status')).body).toEqual({ available: true, model: 'clip-vit-b-32-laion2b', degraded: false, indexedImages: 386 });
  });
});
