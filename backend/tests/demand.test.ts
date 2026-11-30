import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CheckoutResponse, DemandGroupDetail, DemandGroupsResponse, DemandOpportunitiesResponse, DemandOverview } from '@threadkart/shared';
import { pool } from '../src/db/pool.js';
import { seed } from '../scripts/seed.js';
import { app, createAdmin, registerCustomer, type Session } from './helpers.js';

const K = 5;
/** A moment inside the last complete week (IST), so it falls in the 4-week window. */
const LAST_WEEK = `(date_trunc('week', now() AT TIME ZONE 'Asia/Kolkata') - interval '3 days') AT TIME ZONE 'Asia/Kolkata'`;
const PREV_WINDOW = `(date_trunc('week', now() AT TIME ZONE 'Asia/Kolkata') - interval '33 days') AT TIME ZONE 'Asia/Kolkata'`;

const actor = (n: number) => n.toString(16).padStart(64, 'a');

async function cluster(key: string, label: string, supply?: object): Promise<number> {
  const { rows } = await pool.query(
    `INSERT INTO query_clusters (label, representative_query, attributes, cluster_key) VALUES ($1, 'private text', $2, $3) RETURNING id`,
    [label, JSON.stringify({ residual: [label.toLowerCase()], ...(supply ? { supply } : {}) }), key],
  );
  return rows[0].id;
}

/** One keyword search per actor in [from, to) for `query`, placed in `when` (SQL expression). */
async function searches(clusterId: number, query: string, actors: number[], opts: { results?: number; when?: string; mode?: string; synthetic?: boolean } = {}) {
  const { rows } = await pool.query(`INSERT INTO search_queries (normalized_query, cluster_id) VALUES ($1, $2) ON CONFLICT (normalized_query) DO UPDATE SET cluster_id = $2 RETURNING id`, [query, clusterId]);
  const ids: number[] = [];
  for (const a of actors) {
    const r = await pool.query(
      `INSERT INTO search_events (actor_hash, query_id, raw_query, search_type, filters, result_count, cluster_id, is_synthetic, created_at)
       VALUES ($1, $2, $3, 'KEYWORD', $4, $5, $6, $7, ${opts.when ?? LAST_WEEK}) RETURNING id`,
      [actor(a), rows[0].id, query, JSON.stringify({ matchMode: opts.mode ?? 'exact' }), opts.results ?? 0, clusterId, opts.synthetic ?? false],
    );
    ids.push(r.rows[0].id);
  }
  return ids;
}

const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);

let admin: Session;
const get = (p: string) => request(app).get(`/api/v1${p}`).set('Authorization', `Bearer ${admin.accessToken}`);

beforeEach(async () => {
  await pool.query('TRUNCATE query_clusters, demand_runs RESTART IDENTITY CASCADE');
  admin = await createAdmin();
});

describe('demand dashboard API', () => {
  it('is admin-only', async () => {
    expect((await request(app).get('/api/v1/admin/demand/overview')).status).toBe(401);
    const c = await registerCustomer();
    expect((await request(app).get('/api/v1/admin/demand/groups').set('Authorization', `Bearer ${c.accessToken}`)).status).toBe(403);
    expect((await get('/admin/demand/groups?weeks=5')).status).toBe(400);
  });

  it('never publishes groups, wordings or previous counts computed from fewer than k people', async () => {
    const bamboo = await cluster('r:bamboo', 'Bamboo', { listings: 0, inStock: 0, lowStock: 0, sellers: 0 });
    const hemp = await cluster('r:hemp', 'Hemp');
    await searches(bamboo, 'bamboo fabric', range(1, K)); // 5 people typed exactly this
    await searches(bamboo, 'bambo fabric', [99]); // 1 person: wording must never appear
    await searches(bamboo, 'bamboo fabric', range(200, 2), { when: PREV_WINDOW }); // previous window: 2 people
    await searches(hemp, 'hemp fabric', range(300, K - 1)); // a group of 4: hidden

    const res = await get('/admin/demand/groups');
    expect(res.status).toBe(200);
    const body = res.body as DemandGroupsResponse;
    expect(body.k).toBe(K);
    expect(body.hiddenGroups).toBe(1);
    expect(body.groups.map((g) => g.label)).toEqual(['Bamboo']);
    const g = body.groups[0]!;
    expect(g).toMatchObject({ searchers: 6, searches: 6, zeroResultPct: 100, unmetPct: 100, unmetSearchers: 6, topQuery: 'bamboo fabric', trend: 'steady' }); // 6 vs 2 is not significant
    expect(g.previousSearchers).toBeNull(); // 2 < k
    expect(g.changePct).toBeNull(); // a change from a withheld base would reveal it
    expect(g.supply).toMatchObject({ listings: 0 });
    expect(JSON.stringify(body)).not.toContain('bambo fabric');
    expect(JSON.stringify(body)).not.toContain('private text');
    expect(JSON.stringify(body)).not.toMatch(/a{40}/); // no actor hashes

    const detail = (await get(`/admin/demand/groups/${bamboo}`)).body as DemandGroupDetail;
    expect(detail.phrasings).toEqual([{ query: 'bamboo fabric', searchers: K }]);
    expect((await get(`/admin/demand/groups/${hemp}`)).status).toBe(404);
  });

  it('separates real and simulated data and withholds the overview below k', async () => {
    const c = await cluster('n:velvet', 'Velvet');
    await searches(c, 'velvet fabric', range(1, 3), { results: 4 });
    await searches(c, 'velvet', range(10, 8), { results: 4, mode: 'any', synthetic: true });

    const real = (await get('/admin/demand/overview')).body as DemandOverview;
    expect(real.current).toBeNull(); // 3 real people
    expect(real.simulatedPct).toBe(0);
    const all = (await get('/admin/demand/overview?scope=ALL')).body as DemandOverview;
    expect(all.current).toMatchObject({ searchers: 11, searches: 11, zeroResultPct: 0 });
    expect(all.current!.unmetPct).toBeCloseTo(72.7, 1); // 8 partial ("any") matches of 11
    expect(all.simulatedPct).toBeCloseTo(72.7, 1);
    expect(all.byType.map((t) => t.type)).toEqual(['KEYWORD']);
    expect(((await get('/admin/demand/groups')).body as DemandGroupsResponse).groups).toEqual([]);
  });

  it('lists only suggestions backed by at least k people', async () => {
    const a = await cluster('r:tencel', 'Tencel');
    const b = await cluster('r:hemp', 'Hemp');
    const { rows } = await pool.query(`INSERT INTO demand_runs (status, finished_at) VALUES ('OK', now()) RETURNING id`);
    const ev = (n: number) => JSON.stringify({ searchers: n, weeks: 4, trend: 'new', changePct: null, listings: 0, inStock: 0 });
    await pool.query(
      `INSERT INTO demand_opportunities (run_id, scope, cluster_id, kind, score, evidence, summary) VALUES ($1, 'REAL', $2, 'SOURCE_NEW', 0.8, $3, 'a'), ($1, 'REAL', $4, 'SOURCE_NEW', 0.9, $5, 'b')`,
      [rows[0].id, a, ev(12), b, ev(K - 1)],
    );
    const res = (await get('/admin/demand/opportunities')).body as DemandOpportunitiesResponse;
    expect(res.opportunities.map((o) => o.label)).toEqual(['Tencel']);
    expect(res.run?.status).toBe('OK');
  });

  it('recompute calls the AI service, is audited, and fails gracefully when it is down', async () => {
    const down = await request(app).post('/api/v1/admin/demand/recompute').set('Authorization', `Bearer ${admin.accessToken}`);
    expect(down.status).toBe(503);
    expect(down.body.error.code).toBe('AI_UNAVAILABLE');

    const server: Server = createServer((req, res) => {
      expect(req.url).toBe('/v1/demand/run');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'OK', runId: 7, groups: 3 }));
    });
    await new Promise<void>((ok) => server.listen(18765, '127.0.0.1', ok));
    try {
      const ok = await request(app).post('/api/v1/admin/demand/recompute').set('Authorization', `Bearer ${admin.accessToken}`);
      expect(ok.status).toBe(200);
      const audit = await pool.query(`SELECT entity_id FROM audit_logs WHERE action = 'DEMAND_RECOMPUTE'`);
      expect(audit.rows).toEqual([{ entity_id: '7' }]);
    } finally {
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  });
});

// ------------------------------------------------------------------ attribution (search -> cart -> purchase)

describe('search attribution', () => {
  beforeEach(async () => {
    await seed({ syntheticEvents: false });
  });
  afterEach(async () => {
    await pool.query(`DELETE FROM product_events WHERE NOT is_synthetic`);
  });

  it('logs the match mode, attributes cart adds to the same browser’s search and carries it to the purchase', async () => {
    // Anonymous search in a browser (tk_sid cookie), then the shopper signs in in the same browser.
    const s1 = await request(app).get('/api/v1/products?q=cotton');
    const sid = (s1.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('tk_sid='))!.split(';')[0]!;
    const searchId = s1.body.searchEventId as number;
    expect((await pool.query(`SELECT filters->>'matchMode' AS m FROM search_events WHERE id = $1`, [searchId])).rows[0].m).toBe('exact');
    const someoneElses = (await request(app).get('/api/v1/products?q=silk')).body.searchEventId as number; // different browser

    const s = await registerCustomer(`buyer-${randomUUID().slice(0, 6)}@example.com`);
    await pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [s.userId]);
    const call = (method: 'post', p: string, body: object) => request(app)[method](`/api/v1${p}`).set('Authorization', `Bearer ${s.accessToken}`).set('Cookie', sid).send(body);
    const { rows: v } = await pool.query(
      `SELECT v.id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.status = 'ACTIVE' AND p.price_unit = 'METRE' AND p.is_retail_enabled AND v.is_active ORDER BY v.sku LIMIT 2`,
    );
    for (const x of v) {
      await pool.query(`UPDATE product_variants SET moq = 1, qty_step = 0.5 WHERE id = $1`, [x.id]);
      await pool.query(`UPDATE inventory SET quantity_on_hand = 50, quantity_reserved = 0 WHERE variant_id = $1`, [x.id]);
    }

    await call('post', '/cart/items', { variantId: v[0].id, quantity: 2, attribution: { source: 'SEARCH', searchEventId: searchId } }).expect(201);
    await call('post', '/cart/items', { variantId: v[1].id, quantity: 2, attribution: { source: 'SEARCH', searchEventId: someoneElses } }).expect(201);
    const carts = await pool.query(`SELECT variant_id, source, search_event_id FROM product_events WHERE event_type = 'CART_ADD' ORDER BY id`);
    expect(carts.rows).toEqual([
      { variant_id: v[0].id, source: 'SEARCH', search_event_id: searchId },
      { variant_id: v[1].id, source: 'SEARCH', search_event_id: null }, // another browser's search is not accepted
    ]);

    const addr = await call('post', '/users/me/addresses', { recipientName: 'Asha Patel', phone: '9876543210', line1: '12 MG Road', city: 'Surat', state: 'Gujarat', postalCode: '395003' });
    const order = (await call('post', '/checkout', { addressId: addr.body.address.id, idempotencyKey: randomUUID().replace(/-/g, '') })).body as CheckoutResponse;
    const sim = await call('post', '/payments/mock/checkout', { orderId: order.orderId, outcome: 'success' });
    await call('post', '/payments/verify', { orderId: order.orderId, razorpayOrderId: sim.body.razorpay_order_id, razorpayPaymentId: sim.body.razorpay_payment_id, razorpaySignature: sim.body.razorpay_signature }).expect(200);
    const bought = await pool.query(`SELECT variant_id, source, search_event_id FROM product_events WHERE event_type = 'PURCHASE' ORDER BY variant_id`);
    expect(bought.rows).toEqual(
      expect.arrayContaining([
        { variant_id: v[0].id, source: 'SEARCH', search_event_id: searchId },
        { variant_id: v[1].id, source: 'SEARCH', search_event_id: null },
      ]),
    );
  });
});
