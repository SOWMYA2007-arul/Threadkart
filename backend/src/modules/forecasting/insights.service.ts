/**
 * "What will sell next month, what's slowing down, how much stock to keep, which categories are
 * growing": built from the latest demand forecast and the sales history it was trained on.
 *
 * Windows (all relative to the last day of training history, E):
 *   prev4 = E-55 … E-28 (actual), last4 = E-27 … E (actual), next4 = the next 4 forecast weeks.
 *
 * Stock advice per colour/size: the product forecast is split by each variant's share of the last
 * 12 weeks' sales. Recommended stock = 90th-percentile demand over 4 weeks (about 2 weeks to restock
 * plus 2 weeks' buffer); reorder = recommended − available.
 *
 * Privacy: sellers only see their own products; marketplace category totals are shown to a seller
 * only for categories with at least MIN_SELLERS sellers, so no single competitor's sales can be read.
 */
import type { CategoryTrend, MarketInsights, OutlookRow, StockPlanRow } from '@threadkart/shared';
import { pool } from '../../db/pool.js';
import { latestRun, runInfo } from './forecast.service.js';

const MIN_SELLERS = 3;
const UNIT: Record<string, string> = { METRE: 'm', PIECE: 'pcs', SET: 'sets', KG: 'kg', ROLL: 'rolls' };
const round1 = (n: number) => Math.round(n * 10) / 10;
const change = (now: number, before: number) => (before > 0 ? (now - before) / before : now > 0 ? 1 : 0);
const dayStr = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => dayStr(new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000));

interface ProductRow {
  product_id: string; name: string; slug: string; category: string; image: string | null; price_unit: string; seller: string;
  last4: number; next4: number; low4: number; high4: number; sd: number; peak_week: string | null; peak_reason: string | null;
}

export async function marketInsights(opts: { sellerId?: string } = {}): Promise<MarketInsights | null> {
  const run = await latestRun('DEMAND');
  if (!run) return null;
  const src = run.uses_synthetic ? 'SYNTHETIC' : 'ORDERS';
  const E = String(run.train_end).slice(0, 10); // yyyy-mm-dd
  const w = { lastFrom: addDays(E, -27), lastTo: E, nextFrom: addDays(E, 1), nextTo: addDays(E, 28) };
  const seller = opts.sellerId ?? null;

  // ---- products: last 4 weeks sold vs next 4 weeks forecast
  const { rows: products } = await pool.query<ProductRow>(
    `WITH last AS (
       SELECT v.product_id, sum(sd.quantity_sold)::float8 AS q FROM sales_daily sd JOIN product_variants v ON v.id = sd.variant_id
        WHERE sd.source = $2 AND sd.sale_date BETWEEN $3::date AND $4::date GROUP BY 1),
     nxt AS (
       -- weekly P10/P90 -> a standard deviation per week (P90 - P10 = 2.563 sd); weeks add up in variance
       SELECT fr.product_id, sum(fr.predicted)::float8 AS q,
              sqrt(sum(power((fr.upper_bound - fr.lower_bound) / 2.563, 2)))::float8 AS sd
         FROM forecast_results fr
        WHERE fr.run_id = $1 AND fr.product_id IS NOT NULL AND fr.forecast_date BETWEEN $5::date AND $6::date GROUP BY 1)
     SELECT p.id AS product_id, p.name, p.slug, c.name AS category, p.price_unit, s.business_name AS seller,
            (SELECT url FROM product_images WHERE product_id = p.id ORDER BY is_primary DESC, sort_order LIMIT 1) AS image,
            coalesce(last.q, 0) AS last4, nxt.q AS next4, greatest(nxt.q - 1.2816 * nxt.sd, 0) AS low4, nxt.q + 1.2816 * nxt.sd AS high4, nxt.sd,
            to_char(fs.peak_week, 'YYYY-MM-DD') AS peak_week, fs.peak_reason
       FROM nxt JOIN products p ON p.id = nxt.product_id JOIN categories c ON c.id = p.category_id JOIN sellers s ON s.id = p.seller_id
       LEFT JOIN last ON last.product_id = p.id
       LEFT JOIN forecast_product_summaries fs ON fs.run_id = $1 AND fs.product_id = p.id
      WHERE p.status = 'ACTIVE' AND ($7::uuid IS NULL OR p.seller_id = $7)`,
    [run.id, src, w.lastFrom, w.lastTo, w.nextFrom, w.nextTo, seller],
  );
  const outlook = (r: ProductRow): OutlookRow => ({
    productId: r.product_id, name: r.name, slug: r.slug, category: r.category, image: r.image, unit: UNIT[r.price_unit] ?? '',
    last4: round1(r.last4), next4: round1(r.next4), low4: round1(r.low4), high4: round1(r.high4), change: change(r.next4, r.last4),
    reason: r.peak_week && r.peak_week >= w.nextFrom && r.peak_week <= w.nextTo ? r.peak_reason : null,
    ...(seller ? {} : { seller: r.seller }),
  });
  const all = products.map(outlook);
  const rising = all.filter((p) => p.next4 >= 3 && p.change >= 0.15).sort((a, b) => b.next4 - b.last4 - (a.next4 - a.last4)).slice(0, 8);
  const declining = all.filter((p) => p.last4 >= 3 && p.change <= -0.15).sort((a, b) => a.next4 - a.last4 - (b.next4 - b.last4)).slice(0, 8);

  // ---- stock plan per colour/size (seller view only: it's about their own stock)
  let stockPlan: StockPlanRow[] = [];
  if (seller) {
    const { rows } = await pool.query<{
      product_id: string; variant_id: string; name: string; colour: string; size: string | null; price_unit: string; available: number; share: number;
    }>(
      `WITH v12 AS (
         SELECT v.product_id, v.id AS variant_id, coalesce(sum(sd.quantity_sold), 0)::float8 AS q
           FROM product_variants v LEFT JOIN sales_daily sd ON sd.variant_id = v.id AND sd.source = $1 AND sd.sale_date > $2::date - 84 AND sd.sale_date <= $2::date
          WHERE v.is_active GROUP BY 1, 2)
       SELECT p.id AS product_id, v.id AS variant_id, p.name, v.colour_name AS colour, v.size_label AS size, p.price_unit,
              (i.quantity_on_hand - i.quantity_reserved)::float8 AS available,
              CASE WHEN sum(v12.q) OVER (PARTITION BY p.id) > 0 THEN v12.q / sum(v12.q) OVER (PARTITION BY p.id)
                   ELSE 1.0 / count(*) OVER (PARTITION BY p.id) END AS share
         FROM v12 JOIN product_variants v ON v.id = v12.variant_id JOIN products p ON p.id = v.product_id JOIN inventory i ON i.variant_id = v.id
        WHERE p.seller_id = $3 AND p.status = 'ACTIVE'`,
      [src, E, seller],
    );
    const byProduct = new Map(products.map((p) => [p.product_id, p]));
    stockPlan = rows
      .map((r): StockPlanRow | null => {
        const p = byProduct.get(r.product_id);
        if (!p) return null;
        // a variant's share of the product's demand; its uncertainty scales with sqrt(share) (counts add up like Poisson)
        const next4 = p.next4 * r.share;
        const recommended = Math.ceil(next4 + 1.2816 * p.sd * Math.sqrt(r.share));
        const perDay = next4 / 28;
        return {
          productId: r.product_id, variantId: r.variant_id, name: r.name,
          variant: [r.colour, r.size ? `Size ${r.size}` : null].filter(Boolean).join(' · '),
          unit: UNIT[r.price_unit] ?? '', available: round1(r.available), next4: round1(next4), recommended,
          reorder: Math.max(0, Math.ceil(recommended - r.available)),
          daysOfCover: perDay > 0 ? Math.floor(r.available / perDay) : null,
        };
      })
      .filter((r): r is StockPlanRow => r !== null && r.reorder > 0)
      .sort((a, b) => (a.daysOfCover ?? 999) - (b.daysOfCover ?? 999) || b.reorder - a.reorder)
      .slice(0, 30);
  }

  // ---- categories across the marketplace
  const { rows: cats } = await pool.query<{
    slug: string; name: string; grp: string | null; is_group: boolean; unit: string; prev4: number; last4: number; next4: number; products: number; sellers: number;
  }>(
    `WITH sold AS (
       SELECT v.product_id,
              sum(sd.quantity_sold) FILTER (WHERE sd.sale_date BETWEEN $3::date - 28 AND $3::date - 1)::float8 AS prev4,
              sum(sd.quantity_sold) FILTER (WHERE sd.sale_date BETWEEN $3::date AND $4::date)::float8 AS last4
         FROM sales_daily sd JOIN product_variants v ON v.id = sd.variant_id
        WHERE sd.source = $2 AND sd.sale_date BETWEEN $3::date - 28 AND $4::date GROUP BY 1),
     nxt AS (
       SELECT fr.product_id, sum(fr.predicted)::float8 AS q FROM forecast_results fr
        WHERE fr.run_id = $1 AND fr.product_id IS NOT NULL AND fr.forecast_date BETWEEN $5::date AND $6::date GROUP BY 1)
     SELECT CASE WHEN GROUPING(c.slug) = 1 THEN coalesce(parent.slug, 'other') ELSE c.slug END AS slug,
            CASE WHEN GROUPING(c.slug) = 1 THEN coalesce(parent.name, 'Other') ELSE c.name END AS name,
            CASE WHEN GROUPING(c.slug) = 1 THEN NULL ELSE parent.name END AS grp,
            GROUPING(c.slug) = 1 AS is_group,
            mode() WITHIN GROUP (ORDER BY p.price_unit) AS unit,
            coalesce(sum(sold.prev4), 0) AS prev4, coalesce(sum(sold.last4), 0) AS last4, coalesce(sum(nxt.q), 0) AS next4,
            count(DISTINCT p.id)::int AS products, count(DISTINCT p.seller_id)::int AS sellers
       FROM products p JOIN categories c ON c.id = p.category_id LEFT JOIN categories parent ON parent.id = c.parent_id
       LEFT JOIN sold ON sold.product_id = p.id LEFT JOIN nxt ON nxt.product_id = p.id
      WHERE p.status = 'ACTIVE'
      GROUP BY GROUPING SETS ((c.slug, c.name, parent.slug, parent.name), (parent.slug, parent.name))`,
    [run.id, src, w.lastFrom, w.lastTo, w.nextFrom, w.nextTo],
  );
  const categories: CategoryTrend[] = cats
    .filter((c) => c.last4 + c.next4 > 0 && !(c.is_group && c.slug === 'other') && (!seller || c.sellers >= MIN_SELLERS))
    .map((c) => ({
      level: c.is_group ? ('group' as const) : ('category' as const), slug: c.slug, name: c.name, group: c.grp, unit: UNIT[c.unit] ?? '', prev4: round1(c.prev4), last4: round1(c.last4), next4: round1(c.next4),
      recentChange: change(c.last4, c.prev4), nextChange: change(c.next4, c.last4), products: c.products, sellers: c.sellers,
    }))
    .sort((a, b) => b.nextChange - a.nextChange);

  return { run: runInfo(run), window: w, rising, declining, stockPlan, categories, minSellers: seller ? MIN_SELLERS : 1 };
}
