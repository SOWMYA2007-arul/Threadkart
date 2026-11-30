import { createServer, type IncomingMessage, type Server } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { seed } from '../scripts/seed.js';
import { fuse } from '../src/modules/ai/assistant.routes.js';
import { app } from './helpers.js';

/**
 * The Python service is replaced by a stub that returns what each test chooses and records what Node sends.
 * Understanding, Gemini and grounding are tested in ai-service/tests; here we test retrieval, relaxation,
 * fusion, what facts reach the LLM, privacy of analytics and failure handling.
 */
let server: Server | null = null;
let understand: (body: Record<string, unknown>) => unknown = () => ({});
let answer: (body: Record<string, unknown>) => unknown = () => ({});
const calls: { path: string; body: Record<string, unknown> }[] = [];
const read = (req: IncomingMessage) => new Promise<string>((ok) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => ok(s)); });

async function startStub() {
  server = createServer(async (req, res) => {
    const body = JSON.parse((await read(req)) || '{}');
    calls.push({ path: req.url ?? '', body });
    const out = req.url === '/v1/assistant/understand' ? understand(body) : req.url === '/v1/assistant/answer' ? answer(body) : { llm: { enabled: false }, semantic: { enabled: false } };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  });
  await new Promise<void>((ok) => server!.listen(18765, '127.0.0.1', ok));
}
const stopStub = () => new Promise<void>((ok) => (server ? server.close(() => ok()) : ok()));
beforeAll(startStub);
afterAll(stopStub);

const F = (over: Record<string, unknown> = {}) => ({
  materials: [], patterns: [], colours: [], usage: [], occasions: [], priceMin: null, priceMax: null, gsmMin: null, gsmMax: null,
  quantity: null, wholesale: false, sort: null, keywords: [], ...over,
});
const basicAnswer = (body: Record<string, unknown>) => {
  const products = body.products as { ref: string }[];
  return { text: products.length ? `Try [${products[0]!.ref}].` : 'Nothing found.', recommended: products.slice(0, 2).map((p) => p.ref).reverse(), followUps: ['Cheaper?'], mode: 'basic', notice: 'llm_disabled', sources: [] };
};

beforeEach(async () => {
  calls.length = 0;
  await seed({ syntheticEvents: false });
  answer = basicAnswer;
});

const chat = (message: string, extra: Record<string, unknown> = {}) => request(app).post('/api/v1/assistant/chat').send({ message, ...extra });

describe('POST /assistant/chat', () => {
  it('retrieves live catalogue matches, sends DB facts (not model text) to the answerer, and logs filters only', async () => {
    understand = () => ({ understanding: { intent: 'search', filters: F({ materials: ['COTTON'], usage: ['KURTA'], priceMax: 400 }) }, extractor: 'rules', semantic: [] });
    const res = await chat('cotton kurta fabric under 400, my number is 9876543210');
    expect(res.status).toBe(200);
    const r = res.body;
    expect(r.intent).toBe('search');
    expect(r.products.length).toBeGreaterThan(0);
    expect(r.products.length).toBeLessThanOrEqual(8);
    for (const p of r.products) {
      expect(p.material).toBe('COTTON');
      expect(p.priceMin).toBeLessThanOrEqual(400);
      expect(p.available).toBeGreaterThan(0);
    }
    // recommended (reversed by the stub) come first
    expect(r.products[0].id).toBe(r.refs.P2);
    expect(r.products[1].id).toBe(r.refs.P1);
    expect(r.searchUrl).toContain('/search?');
    expect(r.searchUrl).toContain('material=COTTON');
    expect(r.searchUrl).toContain('usage=KURTA');

    const sent = calls.find((c) => c.path === '/v1/assistant/answer')!.body as { products: { ref: string; priceFrom: number; description: string }[] };
    const first = r.products.find((p: { id: string }) => p.id === r.refs.P1);
    expect(sent.products[0]!.priceFrom).toBe(first.priceMin);
    expect(sent.products.every((p) => p.description.length <= 300)).toBe(true);

    const ev = await pool.query(`SELECT search_type, raw_query, filters, result_count FROM search_events`);
    expect(ev.rows).toHaveLength(1);
    expect(ev.rows[0]).toMatchObject({ search_type: 'ASSISTANT', raw_query: null, result_count: r.total });
    expect(JSON.stringify(ev.rows[0].filters)).not.toContain('9876543210');
    expect(ev.rows[0].filters).toMatchObject({ materials: ['COTTON'], usage: ['KURTA'], priceMax: 400, extractor: 'rules' });
  });

  it('loosens filters step by step when nothing matches and says which', async () => {
    understand = () => ({ understanding: { intent: 'search', filters: F({ materials: ['SILK'], usage: ['SAREE'], colours: ['GOLD'], keywords: ['zzzyx'], occasions: ['BRIDAL'] }) }, extractor: 'llm', semantic: [] });
    const r = (await chat('gold zzzyx silk saree for a bride')).body;
    expect(r.relaxed[0]).toBe('the fabric name');
    expect(r.products.length).toBeGreaterThan(0);
    expect(r.filters.keywords).toEqual([]);
    expect(r.filters.materials).toEqual(['SILK']); // fibre and garment are kept longest
    expect(r.filters.usage).toEqual(['SAREE']);
    expect(r.products.every((p: { material: string }) => p.material === 'SILK')).toBe(true);
    expect((calls.find((c) => c.path === '/v1/assistant/answer')!.body as { relaxed: string[] }).relaxed).toEqual(r.relaxed);
  });

  it('fuses semantic candidates only when they pass the same filters', async () => {
    const { rows: linen } = await pool.query(`SELECT id FROM products WHERE material = 'LINEN' AND status = 'ACTIVE' LIMIT 1`);
    const { rows: cotton } = await pool.query(`SELECT id FROM products WHERE material = 'COTTON' AND status = 'ACTIVE' ORDER BY name DESC LIMIT 1`);
    understand = () => ({
      understanding: { intent: 'search', filters: F({ materials: ['COTTON'] }) }, extractor: 'rules',
      semantic: [{ productId: linen[0].id, score: 0.9 }, { productId: cotton[0].id, score: 0.8 }],
    });
    const r = (await chat('cotton')).body;
    const ids = r.products.map((p: { id: string }) => p.id);
    expect(ids).not.toContain(linen[0].id);
    expect(ids).toContain(cotton[0].id); // boosted into the top 8 by the semantic rank
  });

  it('answers knowledge questions from guides without searching or logging', async () => {
    understand = () => ({ understanding: { intent: 'knowledge', filters: F() }, extractor: 'rules', semantic: [] });
    answer = () => ({ text: 'GSM is grams per square metre [K1].', recommended: [], followUps: [], mode: 'ai', sources: [{ ref: 'K1', title: 'GSM: what fabric weight means', excerpt: 'GSM means…' }] });
    const r = (await chat('what is gsm')).body;
    expect(r).toMatchObject({ intent: 'knowledge', mode: 'ai', products: [], searchUrl: null, sources: [{ ref: 'K1', title: 'GSM: what fabric weight means', excerpt: 'GSM means…' }] });
    expect((await pool.query('SELECT count(*)::int AS n FROM search_events')).rows[0].n).toBe(0);
  });

  it('validates input and turns AI outages into a friendly 503', async () => {
    expect((await chat('x'.repeat(501))).status).toBe(400);
    expect((await chat('   ')).status).toBe(400);
    await stopStub();
    try {
      const down = await chat('cotton');
      expect(down.status).toBe(503);
      expect(down.body.error).toMatchObject({ code: 'AI_UNAVAILABLE', message: expect.stringContaining('fabric assistant') });
      expect((await request(app).get('/api/v1/assistant/status')).body).toEqual({ available: false });
    } finally {
      await startStub();
    }
    expect((await request(app).get('/api/v1/assistant/status')).body).toEqual({ available: true, mode: 'basic', semantic: false });
  });
});

describe('reciprocal rank fusion', () => {
  it('rewards items ranked well by both lists', () => {
    const c = (id: string) => ({ id }) as never;
    expect(fuse([c('a'), c('b'), c('c')], [c('c'), c('b'), c('x')]).map((x: { id: string }) => x.id)).toEqual(['c', 'b', 'a', 'x']); // c: ranks 3 + 1, b: 2 + 2 (1/63 + 1/61 > 2/62)
  });
});
