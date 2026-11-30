/**
 * Demand and price forecasts for sellers and admins (computed by the AI service's forecasting job).
 *
 * Sellers see only their own products. Insights are worded as estimates with ranges: "may", "likely
 * range", "assuming no new stock arrives". Market price trends come from a matched-listing index that is
 * only published for weeks with at least 3 sellers, so no competitor's prices can be singled out.
 */
import type { AdminForecastOverview, ForecastInsight, ForecastPoint, ForecastRisk, ForecastRunInfo, ModelScore, PricePosition, SellerForecastDetail, SellerForecastList, SellerForecastRow } from '@threadkart/shared';
import { pool } from '../../db/pool.js';
import { errors } from '../../lib/errors.js';

const NO_RUN = 'No forecast has been run yet. Forecasts need sales history: real orders (26+ weeks) or, for a demo, simulated history (python -m forecasting.synth).';
const UNIT: Record<string, string> = { METRE: 'm', PIECE: 'pcs', SET: 'sets' };

interface RunRow {
  id: string;
  model_name: string;
  uses_synthetic: boolean;
  finished_at: Date;
  horizon_days: number;
  train_start: Date | string;
  train_end: Date | string;
  metrics: Record<string, unknown>;
}

const day = (d: Date | string) => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

export async function latestRun(target: 'DEMAND' | 'PRICE'): Promise<RunRow | null> {
  const { rows } = await pool.query<RunRow>(
    `SELECT id, model_name, uses_synthetic, finished_at, horizon_days, to_char(train_start, 'YYYY-MM-DD') AS train_start, to_char(train_end, 'YYYY-MM-DD') AS train_end, metrics
       FROM forecast_runs WHERE target = $1 AND status = 'SUCCEEDED' ORDER BY started_at DESC LIMIT 1`,
    [target],
  );
  return rows[0] ?? null;
}

export function runInfo(r: RunRow): ForecastRunInfo {
  const models = (r.metrics.models ?? {}) as Record<string, { label?: string }>;
  return {
    id: r.id,
    model: r.model_name,
    modelLabel: models[r.model_name]?.label ?? r.model_name,
    usesSynthetic: r.uses_synthetic,
    finishedAt: r.finished_at.toISOString(),
    horizonWeeks: Math.round(r.horizon_days / 7),
    historyFrom: day(r.train_start),
    historyTo: day(r.train_end),
  };
}

export function riskOf(p: number): ForecastRisk {
  return p >= 0.5 ? 'HIGH' : p >= 0.2 ? 'MEDIUM' : 'LOW';
}

const fmtWeek = (w: string) => new Date(`${w}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const qty = (n: number, unit: string) => `${Math.round(n).toLocaleString('en-IN')} ${UNIT[unit] ?? ''}`.trim();

/** Seller-facing insights, most important first. Every number comes from the forecast; nothing is promised. */
export function insightsFor(
  p: Pick<SellerForecastRow, 'unit' | 'stock' | 'expected' | 'lower' | 'upper' | 'lastPeriod' | 'stockoutProb' | 'stockoutWeek' | 'peakWeek' | 'peakReason' | 'weeksOfCover'>,
  opts: { horizonWeeks: number; historyWeeks: number; peakRatio: number; price: PricePosition | null },
): ForecastInsight[] {
  const out: ForecastInsight[] = [];
  const H = opts.horizonWeeks;
  const pct = Math.round(p.stockoutProb * 100);
  if (p.stockoutProb >= 0.2) {
    const short = Math.max(0, p.upper - p.stock);
    out.push({
      kind: 'STOCKOUT',
      tone: p.stockoutProb >= 0.5 ? 'warning' : 'info',
      title: p.stockoutProb >= 0.5 ? `Likely to run out${p.stockoutWeek ? ` around the week of ${fmtWeek(p.stockoutWeek)}` : ''}` : 'Some risk of running out',
      text:
        `About ${pct}% chance that demand in the next ${H} weeks exceeds the ${qty(p.stock, p.unit)} in stock, assuming no new stock arrives. ` +
        (short > 0 ? `Review inventory: covering a high-demand outcome (90th percentile, ${qty(p.upper, p.unit)}) would need about ${qty(short, p.unit)} more.` : 'Review inventory before the busy weeks.'),
    });
  }
  if (p.weeksOfCover !== null && p.weeksOfCover > 26 && p.stockoutProb < 0.05) {
    out.push({ kind: 'OVERSTOCK', tone: 'info', title: 'Slow-moving stock', text: `At the expected pace, current stock lasts about ${Math.round(p.weeksOfCover)} weeks. Consider a promotion or a smaller next order.` });
  }
  if (p.lastPeriod > 0) {
    const ch = ((p.expected - p.lastPeriod) / p.lastPeriod) * 100;
    if (ch >= 20) out.push({ kind: 'DEMAND_UP', tone: 'success', title: `Demand may rise about ${Math.round(ch)}%`, text: `Expected ${qty(p.expected, p.unit)} over the next ${H} weeks (likely range ${qty(p.lower, p.unit)} – ${qty(p.upper, p.unit)}), compared with ${qty(p.lastPeriod, p.unit)} in the last ${H} weeks.` });
    else if (ch <= -20) out.push({ kind: 'DEMAND_DOWN', tone: 'info', title: `Demand may ease about ${Math.round(-ch)}%`, text: `Expected ${qty(p.expected, p.unit)} over the next ${H} weeks (likely range ${qty(p.lower, p.unit)} – ${qty(p.upper, p.unit)}), compared with ${qty(p.lastPeriod, p.unit)} in the last ${H} weeks.` });
  }
  if (p.peakWeek && p.peakReason && opts.peakRatio >= 1.25) {
    out.push({ kind: 'PEAK', tone: 'info', title: `Busiest expected week: ${fmtWeek(p.peakWeek)}`, text: `${p.peakReason}: that week's forecast is about ${Math.round((opts.peakRatio - 1) * 100)}% above the average of the next ${H} weeks.` });
  }
  const pr = opts.price;
  if (pr && Math.abs(pr.differencePct) >= 10) {
    out.push({
      kind: 'PRICE',
      tone: 'info',
      title: pr.differencePct > 0 ? `${Math.round(pr.differencePct)}% above the median ${pr.material.toLowerCase()} listing` : `${Math.round(-pr.differencePct)}% below the median ${pr.material.toLowerCase()} listing`,
      text:
        `Your ₹${pr.yours.toLocaleString('en-IN')}/m vs ₹${pr.market.toLocaleString('en-IN')}/m for the median ${pr.material.toLowerCase()} listing; ${pr.material.toLowerCase()} prices have been moving about ` +
        `${pr.changePerYearPct > 0 ? '+' : ''}${pr.changePerYearPct}% a year. Context only: craft, weave and quality justify different prices.`,
    });
  }
  if (opts.historyWeeks < 12) {
    out.push({ kind: 'SHORT_HISTORY', tone: 'info', title: 'Little history yet', text: `Based on only ${opts.historyWeeks} weeks of sales, so the forecast leans on similar products. Treat it as rough.` });
  }
  return out;
}

interface SumRow {
  product_id: string;
  name: string;
  slug: string;
  price_unit: SellerForecastRow['unit'];
  image: string | null;
  material: string;
  your_price: string;
  history_weeks: number;
  last_period: string;
  expected: string;
  lower_bound: string;
  upper_bound: string;
  stock_available: string;
  stockout_prob: string;
  stockout_week: string | null;
  peak_week: string | null;
  peak_reason: string | null;
  peak_ratio: string | null;
  seasonality: Record<string, number>;
}

const SUMMARY_SQL = `
  SELECT s.product_id, p.name, p.slug, p.price_unit, p.material,
         (SELECT url FROM product_images pi WHERE pi.product_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order LIMIT 1) AS image,
         (SELECT min(v.base_price) FROM product_variants v WHERE v.product_id = p.id AND v.is_active) AS your_price,
         s.history_weeks, s.last_period, s.expected, s.lower_bound, s.upper_bound, s.stock_available, s.stockout_prob,
         to_char(s.stockout_week, 'YYYY-MM-DD') AS stockout_week, to_char(s.peak_week, 'YYYY-MM-DD') AS peak_week, s.peak_reason, s.seasonality,
         (SELECT max(r.predicted) / nullif(avg(r.predicted), 0) FROM forecast_results r WHERE r.run_id = s.run_id AND r.product_id = s.product_id) AS peak_ratio
    FROM forecast_product_summaries s JOIN products p ON p.id = s.product_id`;

function toRow(r: SumRow, H: number, price: PricePosition | null): SellerForecastRow & { _peakRatio: number; _historyWeeks: number } {
  const expected = Number(r.expected);
  const stock = Number(r.stock_available);
  const base = {
    productId: r.product_id,
    name: r.name,
    slug: r.slug,
    unit: r.price_unit,
    image: r.image,
    stock,
    lastPeriod: Number(r.last_period),
    expected,
    lower: Number(r.lower_bound),
    upper: Number(r.upper_bound),
    changePct: Number(r.last_period) > 0 ? round(((expected - Number(r.last_period)) / Number(r.last_period)) * 100, 0) : null,
    stockoutProb: Number(r.stockout_prob),
    stockoutWeek: r.stockout_week,
    risk: riskOf(Number(r.stockout_prob)),
    weeksOfCover: expected > 0 ? round(stock / (expected / H), 1) : null,
    peakWeek: r.peak_week,
    peakReason: r.peak_reason,
    topInsight: null as ForecastInsight | null,
    _peakRatio: Number(r.peak_ratio ?? 1),
    _historyWeeks: r.history_weeks,
  };
  base.topInsight = insightsFor(base, { horizonWeeks: H, historyWeeks: r.history_weeks, peakRatio: base._peakRatio, price })[0] ?? null;
  return base;
}

const strip = ({ _peakRatio: _a, _historyWeeks: _b, ...row }: ReturnType<typeof toRow>): SellerForecastRow => row;

async function pricePosition(material: string, unit: string, yours: number): Promise<PricePosition | null> {
  if (unit !== 'METRE') return null;
  const run = await latestRun('PRICE');
  if (!run) return null;
  const hist = (run.metrics.history as Record<string, { week: string; median: number; p25: number; p75: number; sellers: number }[]> | undefined)?.[material];
  const t = (run.metrics.trend as Record<string, { changePerYearPct: number; changePerYearRangePct: [number, number]; projection: PricePosition['projection'] } | null> | undefined)?.[material];
  if (!hist?.length || !t) return null;
  const market = hist[hist.length - 1]!.median;
  return {
    material,
    market,
    yours,
    differencePct: round(((yours - market) / market) * 100, 0),
    changePerYearPct: t.changePerYearPct,
    changePerYearRangePct: t.changePerYearRangePct,
    history: hist.slice(-26).map(({ week, median, p25, p75 }) => ({ week, median, p25, p75 })),
    projection: t.projection,
    sellersPerWeek: Math.min(...hist.slice(-26).map((h) => h.sellers)),
  };
}

export async function sellerForecasts(sellerId: string): Promise<SellerForecastList> {
  const run = await latestRun('DEMAND');
  const { rows: active } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM products WHERE seller_id = $1 AND status = 'ACTIVE'`, [sellerId]);
  if (!run) return { run: null, reason: NO_RUN, products: [], withoutForecast: active[0]!.n };
  const H = Math.round(run.horizon_days / 7);
  const { rows } = await pool.query<SumRow>(`${SUMMARY_SQL} WHERE s.run_id = $1 AND p.seller_id = $2 AND p.status = 'ACTIVE'`, [run.id, sellerId]);
  const products = rows.map((r) => strip(toRow(r, H, null)));
  const order = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  products.sort((a, b) => order[a.risk] - order[b.risk] || b.stockoutProb - a.stockoutProb || b.expected - a.expected);
  return { run: runInfo(run), reason: null, products, withoutForecast: Math.max(0, active[0]!.n - products.length) };
}

export async function sellerForecastDetail(sellerId: string, productId: string): Promise<SellerForecastDetail> {
  const run = await latestRun('DEMAND');
  if (!run) throw errors.notFound(NO_RUN);
  const { rows } = await pool.query<SumRow>(`${SUMMARY_SQL} WHERE s.run_id = $1 AND p.seller_id = $2 AND p.id = $3`, [run.id, sellerId, productId]);
  const r = rows[0];
  if (!r) throw errors.notFound('No forecast for this product (not yours, inactive, or not enough sales history)');
  const H = Math.round(run.horizon_days / 7);
  const price = await pricePosition(r.material, r.price_unit, Number(r.your_price));
  const row = toRow(r, H, price);
  const source = (run.metrics.source as string) === 'ORDERS' ? 'ORDERS' : 'SYNTHETIC';
  const { rows: hist } = await pool.query<{ week: string; qty: string }>(
    `SELECT to_char(w.week, 'YYYY-MM-DD') AS week, coalesce(sum(sd.quantity_sold), 0) AS qty
       FROM generate_series(date_trunc('week', $3::date - 7 * 25), date_trunc('week', $3::date), interval '1 week') AS w(week)
       LEFT JOIN product_variants v ON v.product_id = $1
       LEFT JOIN sales_daily sd ON sd.variant_id = v.id AND sd.source = $2 AND sd.sale_date >= w.week AND sd.sale_date < w.week + interval '1 week'
      GROUP BY w.week ORDER BY w.week`,
    [productId, source, day(run.train_end)],
  );
  const { rows: fc } = await pool.query<{ week: string; predicted: string; lower_bound: string; upper_bound: string; stockout_risk: string | null }>(
    `SELECT to_char(forecast_date, 'YYYY-MM-DD') AS week, predicted, lower_bound, upper_bound, stockout_risk
       FROM forecast_results WHERE run_id = $1 AND product_id = $2 ORDER BY forecast_date`,
    [run.id, productId],
  );
  const forecast: ForecastPoint[] = fc.map((f) => ({ week: f.week, median: Number(f.predicted), lower: Number(f.lower_bound), upper: Number(f.upper_bound), stockoutRisk: f.stockout_risk === null ? null : Number(f.stockout_risk) }));
  return {
    run: runInfo(run),
    product: strip(row),
    history: hist.map((h) => ({ week: h.week, qty: Number(h.qty) })),
    forecast,
    insights: insightsFor(row, { horizonWeeks: H, historyWeeks: row._historyWeeks, peakRatio: row._peakRatio, price }),
    seasonality: r.seasonality ?? {},
    price,
  };
}

export async function adminForecastOverview(): Promise<AdminForecastOverview> {
  const run = await latestRun('DEMAND');
  const priceRun = await latestRun('PRICE');
  const empty: AdminForecastOverview = { run: null, reason: NO_RUN, source: null, backtest: null, models: [], selected: null, selectedBy: null, minGainPct: null, intervals: null, importance: [], risk: { high: 0, medium: 0, low: 0 }, categories: [], priceTrends: [] };
  if (!run) return empty;
  const m = run.metrics as {
    source: 'ORDERS' | 'SYNTHETIC';
    backtest?: { from: string; to: string };
    models: Record<string, Omit<ModelScore, 'name' | 'baseline'>>;
    selected: string;
    selectedBy?: string;
    minGainPct?: number;
    intervals?: { weekly_coverage: number; total_coverage: number; alpha: number; sigma: number; n_eval: number };
    importance?: [string, number][];
  };
  const { rows: risk } = await pool.query<{ high: number; medium: number; low: number }>(
    `SELECT count(*) FILTER (WHERE stockout_prob >= 0.5)::int AS high, count(*) FILTER (WHERE stockout_prob >= 0.2 AND stockout_prob < 0.5)::int AS medium,
            count(*) FILTER (WHERE stockout_prob < 0.2)::int AS low FROM forecast_product_summaries WHERE run_id = $1`,
    [run.id],
  );
  const { rows: cats } = await pool.query<{ category: string; products: number; expected: string; last_period: string; high: number }>(
    `SELECT coalesce(parent.name, c.name) AS category, count(*)::int AS products, sum(s.expected) AS expected, sum(s.last_period) AS last_period,
            count(*) FILTER (WHERE s.stockout_prob >= 0.5)::int AS high
       FROM forecast_product_summaries s JOIN products p ON p.id = s.product_id JOIN categories c ON c.id = p.category_id
       LEFT JOIN categories parent ON parent.id = c.parent_id
      WHERE s.run_id = $1 AND p.price_unit = 'METRE' GROUP BY 1 ORDER BY sum(s.expected) DESC`,
    [run.id],
  );
  const baselines = new Set(['naive', 'seasonal_naive', 'moving_average']);
  const trends = (priceRun?.metrics.trend ?? {}) as Record<string, { changePerYearPct: number; changePerYearRangePct: [number, number]; weeksUsed: number } | null>;
  const history = (priceRun?.metrics.history ?? {}) as Record<string, { median: number }[]>;
  return {
    run: runInfo(run),
    reason: null,
    source: m.source,
    backtest: m.backtest ?? null,
    models: Object.entries(m.models).map(([name, s]) => ({ name, ...s, baseline: baselines.has(name) })).sort((a, b) => a.wape - b.wape),
    selected: m.selected,
    selectedBy: m.selectedBy ?? null,
    minGainPct: m.minGainPct ?? null,
    intervals: m.intervals ? { weeklyCoverage: m.intervals.weekly_coverage, totalCoverage: m.intervals.total_coverage, alpha: m.intervals.alpha, sigma: m.intervals.sigma, heldOut: m.intervals.n_eval } : null,
    importance: (m.importance ?? []).map(([feature, share]) => ({ feature, share })),
    risk: risk[0]!,
    categories: cats.map((c) => ({ category: c.category, products: c.products, expected: Number(c.expected), lastPeriod: Number(c.last_period), highRisk: c.high })),
    priceTrends: Object.entries(trends)
      .filter(([, t]) => t)
      .map(([material, t]) => ({ material, market: history[material]?.at(-1)?.median ?? 0, changePerYearPct: t!.changePerYearPct, changePerYearRangePct: t!.changePerYearRangePct, weeks: t!.weeksUsed })),
  };
}
