/**
 * Discover New Collections: deliberately NOT a personalised recommender.
 *
 * Every rail is computed from marketplace-wide signals or editorial rules, so every
 * visitor sees the same thing on a given day. No browsing history is read or stored.
 *   - New arrivals: published in the last 30 days, max 2 per top-level category (variety)
 *   - Trending: weighted views/wishlists/carts across ALL users in the last 7 days,
 *               requiring >= 3 distinct actors (one person can't make something "trend")
 *   - Collections: admin-curated, festival and seasonal, shown only inside their date window
 *   - Category spotlight: rotates daily through top-level categories; the client may pass
 *     categories it has just shown (`exclude`) so the spotlight points somewhere new
 */
import type { CollectionSummary, DiscoverResponse } from '@threadkart/shared';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { TtlCache } from '../../lib/ttlCache.js';
import { cardsByIds } from './catalogue.repo.js';

const VISIBLE = `p.status = 'ACTIVE' AND EXISTS (SELECT 1 FROM sellers s WHERE s.id = p.seller_id AND s.status = 'APPROVED')`;

async function newArrivalIds(limit: number): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM (
       SELECT p.id, p.published_at,
              row_number() OVER (PARTITION BY coalesce(c.parent_id, c.id) ORDER BY p.published_at DESC) AS rn
         FROM products p JOIN categories c ON c.id = p.category_id
        WHERE ${VISIBLE} AND p.published_at > now() - interval '30 days'
     ) x WHERE rn <= 2 ORDER BY published_at DESC LIMIT $1`,
    [limit],
  );
  return rows.map((r) => r.id);
}

/** Most-interacted-with products over 7 days, from the precomputed product_popularity view. */
async function trendingIds(limit: number, includeSynthetic: boolean): Promise<string[]> {
  const k = includeSynthetic ? 'all' : 'real';
  const { rows } = await pool.query<{ id: string }>(
    `SELECT pop.product_id AS id
       FROM product_popularity pop JOIN products p ON p.id = pop.product_id
      WHERE ${VISIBLE} AND pop.actors7_${k} >= 3
      ORDER BY pop.score7_${k} DESC, pop.product_id
      LIMIT $1`,
    [limit],
  );
  return rows.map((r) => r.id);
}

export async function activeCollections(productLimit: number, onlySlug?: string): Promise<CollectionSummary[]> {
  const { rows } = await pool.query<{ id: string; slug: string; name: string; kind: CollectionSummary['kind']; description: string | null; ends_at: Date | null; product_ids: string[] | null }>(
    `SELECT col.id, col.slug, col.name, col.kind, col.description, col.ends_at,
            (SELECT array_agg(cp.product_id ORDER BY cp.sort_order) FROM collection_products cp WHERE cp.collection_id = col.id) AS product_ids
       FROM collections col
      WHERE col.is_active
        AND (col.starts_at IS NULL OR col.starts_at <= now())
        AND (col.ends_at IS NULL OR col.ends_at > now())
        AND ($1::text IS NULL OR col.slug = $1)
      ORDER BY CASE col.kind WHEN 'FESTIVAL' THEN 0 WHEN 'SEASONAL' THEN 1 WHEN 'CURATED' THEN 2 ELSE 3 END, col.sort_order`,
    [onlySlug ?? null],
  );
  const out: CollectionSummary[] = [];
  for (const r of rows) {
    const cards = await cardsByIds(pool, (r.product_ids ?? []).slice(0, productLimit * 2));
    out.push({ slug: r.slug, name: r.name, kind: r.kind, description: r.description, endsAt: r.ends_at?.toISOString() ?? null, products: cards.slice(0, productLimit) });
  }
  return out.filter((c) => c.products.length > 0);
}

interface SpotlightPick {
  category: { slug: string; name: string; description: string | null };
  ids: string[];
}

async function spotlightPick(exclude: string[]): Promise<SpotlightPick | null> {
  const { rows: cats } = await pool.query<{ id: number; slug: string; name: string; description: string | null }>(
    `SELECT c.id, c.slug, c.name, c.description FROM categories c
      WHERE c.parent_id IS NULL AND c.is_active AND NOT (c.slug = ANY($1::text[]))
        AND (SELECT count(*) FROM (SELECT 1 FROM products p JOIN categories cc ON cc.id = p.category_id
              WHERE (cc.id = c.id OR cc.parent_id = c.id) AND ${VISIBLE} LIMIT 4) enough) = 4 -- stops at the 4th
      ORDER BY c.sort_order`,
    [exclude],
  );
  if (!cats.length) return null;
  const dayOfYear = Math.floor((Date.now() - Date.UTC(new Date().getUTCFullYear(), 0, 0)) / 86_400_000);
  const cat = cats[dayOfYear % cats.length]!;
  const { rows } = await pool.query<{ id: string }>(
    `SELECT p.id FROM products p JOIN categories c ON c.id = p.category_id
      WHERE (c.id = $1 OR c.parent_id = $1) AND ${VISIBLE}
      ORDER BY md5(p.id::text || current_date::text) LIMIT 8`,
    [cat.id],
  );
  return { category: { slug: cat.slug, name: cat.name, description: cat.description }, ids: rows.map((r) => r.id) };
}

/** Which products each Discover section shows. The cards themselves are always built live. */
interface DiscoverPicks {
  newIds: string[];
  trendIds: string[];
  trendingIsReal: boolean;
  spotlight: SpotlightPick | null;
}

async function pick(exclude: string[]): Promise<DiscoverPicks> {
  let trendingIsReal = true;
  let trendIds = await trendingIds(12, false);
  if (trendIds.length < 4 && env.includeSyntheticEvents) {
    trendIds = await trendingIds(12, true);
    trendingIsReal = false;
  }
  const [newIds, spotlight] = await Promise.all([newArrivalIds(12), spotlightPick(exclude)]);
  return { newIds, trendIds, trendingIsReal, spotlight };
}

const picksCache = new TtlCache<DiscoverPicks>(env.CATALOGUE_CACHE_SECONDS * 1000, 200);

export async function discover(exclude: string[]): Promise<DiscoverResponse> {
  const p = await picksCache.get(JSON.stringify([...exclude].sort()), () => pick(exclude));
  const [newArrivals, trending, collections, spotlightCards] = await Promise.all([
    cardsByIds(pool, p.newIds),
    cardsByIds(pool, p.trendIds),
    activeCollections(8),
    p.spotlight ? cardsByIds(pool, p.spotlight.ids) : Promise.resolve([]),
  ]);
  return {
    newArrivals,
    trending,
    trendingIsReal: p.trendingIsReal && trending.length > 0,
    collections,
    spotlight: p.spotlight ? { category: p.spotlight.category, products: spotlightCards } : null,
  };
}
