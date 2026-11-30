import { createServer, type Server } from 'node:http';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AdminForecastOverview, MarketInsights, SellerForecastDetail, SellerForecastList } from '@threadkart/shared';
import { pool } from '../src/db/pool.js';
import { insightsFor } from '../src/modules/forecasting/forecast.service.js';
import { SAMPLE_SELLER_PASSWORD, seed } from '../scripts/seed.js';
import { app, createAdmin } from './helpers.js';

describe('seller insights wording', () => {
  const base = { unit: 'METRE' as const, stock: 100, expected: 200, lower: 120, upper: 320, lastPeriod: 150, stockoutProb: 0.9, stockoutWeek: '2026-12-21', peakWeek: '2026-11-02', peakReason: 'Diwali shopping', weeksOfCover: 4 };
  const opts = { horizonWeeks: 8, historyWeeks: 60, peakRatio: 1.4, price: null };

  it('warns about stock-outs with the assumption stated and a review amount, never a promise', () => {
    const [first, ...rest] = insightsFor(base, opts);
    expect(first).toMatchObject({ kind: 'STOCKOUT', tone: 'warning', title: 'Likely to run out around the week of 21 Dec' });
    expect(first!.text).toContain('About 90% chance');
    expect(first!.text).toContain('assuming no new stock arrives');
    expect(first!.text).toContain('would need about 220 m more');
    expect(rest.map((i) => i.kind)).toEqual(['DEMAND_UP', 'PEAK']);
    expect(rest[0]!.text).toContain('likely range 120 m – 320 m');
    expect(JSON.stringify(insightsFor(base, opts))).not.toMatch(/will sell|guarantee/i);
  });

  it('flags slow stock, short history and price position only when they apply', () => {
    const slow = insightsFor({ ...base, stock: 2000, stockoutProb: 0.01, weeksOfCover: 80, expected: 150, peakReason: null }, { ...opts, historyWeeks: 6 });
    expect(slow.map((i) => i.kind)).toEqual(['OVERSTOCK', 'SHORT_HISTORY']);
    const price = { material: 'SILK', market: 1000, yours: 1300, differencePct: 30, changePerYearPct: 5.2, changePerYearRangePct: [5, 5.4] as [number, number], history: [], projection: [], sellersPerWeek: 3 };
    const priced = insightsFor({ ...base, stockoutProb: 0, peakReason: null, expected: 150 }, { ...opts, price });
    expect(priced).toEqual([expect.objectContaining({ kind: 'PRICE', title: '30% above the median silk listing' })]);
  });
});

async function sellerToken(email: string) {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password: SAMPLE_SELLER_PASSWORD });
  return res.body.accessToken as string;
}

describe('forecast API', () => {
  let ownProduct: string;
  let otherProduct: string;
  let token: string;

  beforeEach(async () => {
    await pool.query('TRUNCATE forecast_runs CASCADE');
    await seed({ syntheticEvents: false });
    const { rows: sellers } = await pool.query<{ id: string; email: string }>(
      `SELECT s.id, u.email FROM sellers s JOIN users u ON u.id = s.user_id WHERE s.status = 'APPROVED' ORDER BY u.email LIMIT 2`,
    );
    const pick = async (sellerId: string) =>
      (await pool.query<{ id: string }>(`SELECT id FROM products WHERE seller_id = $1 AND status = 'ACTIVE' AND price_unit = 'METRE' ORDER BY slug LIMIT 1`, [sellerId])).rows[0]!.id;
    ownProduct = await pick(sellers[0]!.id);
    otherProduct = await pick(sellers[1]!.id);
    token = await sellerToken(sellers[0]!.email);
  });

  async function fakeRun() {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO forecast_runs (target, model_name, model_version, train_start, train_end, horizon_days, metrics, uses_synthetic, status, finished_at)
       VALUES ('DEMAND', 'moving_average', 'test', '2024-11-18', '2026-11-15', 56, $1, true, 'SUCCEEDED', now()) RETURNING id`,
      [JSON.stringify({ source: 'SYNTHETIC', selected: 'moving_average', minGainPct: 2, backtest: { from: '2026-05-04', to: '2026-11-15' },
        models: { moving_average: { label: '8-week average', wape: 0.56, mae: 20, rmse: 35, mase: 0.76, bias: 0.01, wapeByHorizon: [0.5, 0.6] }, xgboost: { label: 'XGBoost (global)', wape: 0.555, mae: 19, rmse: 34, mase: 0.75, bias: 0.03, wapeByHorizon: [0.5, 0.6] } },
        intervals: { weekly_coverage: 0.78, total_coverage: 0.8, alpha: 0.8, sigma: 0.2, n_eval: 100 }, importance: [['mean13', 0.2]] })],
    );
    const id = rows[0]!.id;
    for (const [pid, prob] of [[ownProduct, 0.9], [otherProduct, 0.1]] as const) {
      await pool.query(
        `INSERT INTO forecast_product_summaries (run_id, product_id, horizon_weeks, history_weeks, last_period, expected, lower_bound, upper_bound, stock_available, stockout_prob, stockout_week, peak_week, peak_reason)
         VALUES ($1, $2, 8, 104, 150, 200, 120, 320, 100, $3, '2026-12-21', '2026-11-16', NULL)`,
        [id, pid, prob],
      );
      for (let k = 0; k < 8; k++) {
        await pool.query(
          `INSERT INTO forecast_results (run_id, product_id, forecast_date, predicted, lower_bound, upper_bound, stockout_risk) VALUES ($1, $2, DATE '2026-11-16' + 7 * $3, 25, 10, 40, $4)`,
          [id, pid, k, Math.min(1, k / 7)],
        );
      }
    }
    return id;
  }

  it('explains when there is no forecast yet', async () => {
    const res = await request(app).get('/api/v1/seller/forecasts').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    const body = res.body as SellerForecastList;
    expect(body.run).toBeNull();
    expect(body.reason).toMatch(/forecasting.synth|demo sales history/);
  });

  it("shows a seller only their own products' forecasts", async () => {
    await fakeRun();
    const list = (await request(app).get('/api/v1/seller/forecasts').set('Authorization', `Bearer ${token}`)).body as SellerForecastList;
    expect(list.run).toMatchObject({ model: 'moving_average', modelLabel: '8-week average', usesSynthetic: true, horizonWeeks: 8 });
    expect(list.products.map((p) => p.productId)).toEqual([ownProduct]);
    expect(list.products[0]).toMatchObject({ risk: 'HIGH', expected: 200, lower: 120, upper: 320, changePct: 33, weeksOfCover: 4 });
    expect(list.products[0]!.topInsight?.kind).toBe('STOCKOUT');

    const own = await request(app).get(`/api/v1/seller/forecasts/${ownProduct}`).set('Authorization', `Bearer ${token}`);
    expect(own.status).toBe(200);
    const d = own.body as SellerForecastDetail;
    expect(d.forecast).toHaveLength(8);
    expect(d.forecast[0]).toMatchObject({ week: '2026-11-16', median: 25, lower: 10, upper: 40 });
    expect(d.history).toHaveLength(26);
    expect(d.history.at(-1)!.week).toBe('2026-11-09');

    const other = await request(app).get(`/api/v1/seller/forecasts/${otherProduct}`).set('Authorization', `Bearer ${token}`);
    expect(other.status).toBe(404);
  });

  it('next-month insights: growth, a stock plan per colour/size, and category trends without exposing one seller', async () => {
    const empty = await request(app).get('/api/v1/seller/insights').set('Authorization', `Bearer ${token}`);
    expect(empty.body).toEqual({ insights: null });
    await fakeRun();
    // 60 sold in the last 4 weeks (all on one variant) vs 4 x 25 = 100 forecast -> +67%
    const { rows: v } = await pool.query<{ id: string; available: number }>(
      `SELECT v.id, (i.quantity_on_hand - i.quantity_reserved)::float8 AS available FROM product_variants v JOIN inventory i ON i.variant_id = v.id WHERE v.product_id = $1 ORDER BY v.sku LIMIT 1`,
      [ownProduct],
    );
    await pool.query('UPDATE inventory SET quantity_on_hand = 20, quantity_reserved = 0 WHERE variant_id = $1', [v[0]!.id]);
    for (let d = 0; d < 4; d++) {
      await pool.query(`INSERT INTO sales_daily (variant_id, sale_date, source, quantity_sold, revenue) VALUES ($1, DATE '2026-11-15' - 7 * $2, 'SYNTHETIC', 15, 0)`, [v[0]!.id, d]);
    }
    const i = (await request(app).get('/api/v1/seller/insights').set('Authorization', `Bearer ${token}`)).body.insights as MarketInsights;
    expect(i.window).toEqual({ lastFrom: '2026-10-19', lastTo: '2026-11-15', nextFrom: '2026-11-16', nextTo: '2026-12-13' });
    expect(i.rising.map((r) => r.productId)).toEqual([ownProduct]); // never another seller's product
    expect(i.rising[0]).toMatchObject({ last4: 60, next4: 100 });
    expect(i.rising[0]!.change).toBeCloseTo(0.667, 2);
    // keep = ceil(100 + 1.2816 x sqrt(4) x (40 - 10) / 2.563) = ceil(130.006) = 131
    const plan = i.stockPlan.find((r) => r.variantId === v[0]!.id)!;
    expect(plan).toMatchObject({ available: 20, next4: 100, recommended: 131, reorder: 111, daysOfCover: 5 });
    expect(i.stockPlan.every((r) => r.productId === ownProduct)).toBe(true);
    expect(i.categories.every((c) => c.sellers >= 3)).toBe(true);
    expect(i.minSellers).toBe(3);

    const admin = await createAdmin();
    const a = (await request(app).get('/api/v1/admin/insights').set('Authorization', `Bearer ${admin.accessToken}`)).body.insights as MarketInsights;
    expect(a.rising.map((r) => r.productId).sort()).toEqual([ownProduct, otherProduct].sort()); // admins see every seller
    expect(a.rising[0]!.seller).toEqual(expect.any(String));
    expect(a.stockPlan).toEqual([]);
    expect(a.categories.length).toBeGreaterThan(0);
    expect((await request(app).get('/api/v1/admin/insights').set('Authorization', `Bearer ${token}`)).status).toBe(403);
  });

  it('gives admins the model comparison and keeps sellers out', async () => {
    await fakeRun();
    const admin = await createAdmin();
    const res = await request(app).get('/api/v1/admin/forecasts').set('Authorization', `Bearer ${admin.accessToken}`);
    const o = res.body as AdminForecastOverview;
    expect(o.models.map((m) => [m.name, m.baseline])).toEqual([['xgboost', false], ['moving_average', true]]);
    expect(o).toMatchObject({ selected: 'moving_average', source: 'SYNTHETIC', risk: { high: 1, medium: 0, low: 1 }, intervals: { weeklyCoverage: 0.78, totalCoverage: 0.8 } });
    expect((await request(app).get('/api/v1/admin/forecasts').set('Authorization', `Bearer ${token}`)).status).toBe(403);
    expect((await request(app).get('/api/v1/seller/forecasts').set('Authorization', `Bearer ${admin.accessToken}`)).status).toBe(403);
  });

  it('runs through the AI service and audits it', async () => {
    const admin = await createAdmin();
    const down = await request(app).post('/api/v1/admin/forecasts/run').set('Authorization', `Bearer ${admin.accessToken}`);
    expect(down.status).toBe(503);
    const server: Server = createServer((req, res) => {
      expect(req.url).toBe('/v1/forecasting/run');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'SUCCEEDED', runId: 'r1', selected: 'xgboost' }));
    });
    await new Promise<void>((ok) => server.listen(18765, '127.0.0.1', ok));
    try {
      const ok = await request(app).post('/api/v1/admin/forecasts/run').set('Authorization', `Bearer ${admin.accessToken}`);
      expect(ok.body).toMatchObject({ status: 'SUCCEEDED', selected: 'xgboost' });
      expect((await pool.query(`SELECT entity_id FROM audit_logs WHERE action = 'FORECAST_RUN'`)).rows).toEqual([{ entity_id: 'r1' }]);
    } finally {
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  });
});
