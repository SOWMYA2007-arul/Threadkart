import { createServer, type IncomingMessage, type Server } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { seed } from '../scripts/seed.js';
import { app, createAdmin, registerCustomer } from './helpers.js';

/** Stub AI service: returns matches chosen by the test (scoring itself is tested in ai-service/tests). */
let server: Server | null = null;
const calls: { path: string; body: Record<string, unknown> }[] = [];
let ids: string[] = [];
const read = (req: IncomingMessage) => new Promise<string>((ok) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => ok(s)); });
const match = (productId: string, i: number) => ({ productId, score: 0.9 - i / 10, role: 'as a dupatta', colour: 'Mustard', reasons: [{ code: 'colour_complementary', text: 'Mustard with your Indigo: opposite hues' }] });

async function startStub() {
  server = createServer(async (req, res) => {
    const body = JSON.parse((await read(req)) || '{}');
    calls.push({ path: req.url ?? '', body });
    const results = ids.filter((id) => id !== body.productId).map(match);
    const out = req.url === '/v1/matching/complements' ? { results, anchorColour: 'Indigo' } : { results, visual: true };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  });
  await new Promise<void>((ok) => server!.listen(18765, '127.0.0.1', ok));
}
const stopStub = () => new Promise<void>((ok) => (server ? server.close(() => ok()) : ok()));
beforeAll(startStub);
afterAll(stopStub);
beforeEach(async () => {
  calls.length = 0;
  await seed({ syntheticEvents: false });
  ids = (await pool.query(`SELECT id FROM products WHERE status = 'ACTIVE' ORDER BY name LIMIT 4`)).rows.map((r) => r.id);
});

describe('GET /products/:id/matches', () => {
  it('hydrates live products with reasons and forwards the selected colour', async () => {
    await pool.query(`UPDATE products SET status = 'ARCHIVED' WHERE id = $1`, [ids[2]]);
    const res = await request(app).get(`/api/v1/products/${ids[0]}/matches?colour=%232E3A87`);
    expect(res.status).toBe(200);
    expect(res.body.available).toBe(true);
    expect(res.body.anchorColour).toBe('Indigo');
    expect(res.body.complements.map((m: { product: { id: string } }) => m.product.id)).toEqual([ids[1], ids[3]]); // archived one dropped
    expect(res.body.complements[0]).toMatchObject({ role: 'as a dupatta', colour: 'Mustard', reasons: [{ code: 'colour_complementary' }] });
    expect(res.body.complements[0].score).toBeUndefined();
    expect(calls.find((c) => c.path === '/v1/matching/complements')!.body).toMatchObject({ productId: ids[0], colourHex: '#2E3A87' });
  });

  it('ignores a malformed colour, 404s malformed ids and hides sections when the AI service is down', async () => {
    await request(app).get(`/api/v1/products/${ids[0]}/matches?colour=red;drop`).expect(200);
    expect(calls.at(-1)!.body.colourHex).toBeUndefined();
    expect((await request(app).get('/api/v1/products/not-a-uuid/matches')).status).toBe(404);
    await stopStub();
    try {
      const r = await request(app).get(`/api/v1/products/${ids[0]}/matches`);
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ available: false, similar: [], complements: [], anchorColour: null });
    } finally {
      await startStub();
    }
  });
});

describe('admin match labelling', () => {
  it('serves unlabelled suggestions, stores labels (audited) and reports precision', async () => {
    const admin = await createAdmin();
    const auth = { Authorization: `Bearer ${admin.accessToken}` };
    const customer = await registerCustomer('shopper@example.com');
    expect((await request(app).get('/api/v1/admin/matching/queue').set('Authorization', `Bearer ${customer.accessToken}`)).status).toBe(403);

    const q = (await request(app).get('/api/v1/admin/matching/queue?task=complements').set(auth)).body;
    expect(q.anchor.id).toBeTruthy();
    expect(q.candidates.length).toBeGreaterThan(0);
    const anchor = q.anchor.id as string;
    const first = q.candidates[0].product.id as string;
    await request(app).post('/api/v1/admin/matching/labels').set(auth).send({ sourceProductId: anchor, candidateProductId: first, label: 'GOOD', role: 'as a dupatta' }).expect(204);
    await request(app).post('/api/v1/admin/matching/labels').set(auth).send({ sourceProductId: anchor, candidateProductId: first, label: 'POOR', role: 'as a dupatta' }).expect(204); // relabel = update
    expect((await request(app).post('/api/v1/admin/matching/labels').set(auth).send({ sourceProductId: anchor, candidateProductId: anchor, label: 'GOOD' })).status).toBe(400);

    const rows = (await pool.query('SELECT label, match_role FROM match_labels')).rows;
    expect(rows).toEqual([{ label: 'POOR', match_role: 'as a dupatta' }]);
    expect((await pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'MATCH_LABEL'`)).rows[0].n).toBe(2);
    const stats = (await request(app).get('/api/v1/admin/matching/stats').set(auth)).body.items;
    expect(stats).toEqual([{ task: 'complements', good: 0, total: 1, precision: 0 }]);
  });
});
