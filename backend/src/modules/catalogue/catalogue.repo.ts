/**
 * Catalogue read queries. Public visibility rule, enforced in every query:
 *   product.status = 'ACTIVE' AND seller.status = 'APPROVED' AND >= 1 active variant.
 *
 * All dynamic SQL is assembled from fixed fragments; user values only ever travel as
 * bind parameters ($n). Sort keys come from an allow-list.
 */
import type {
  CategoryNode,
  ProductCard,
  ProductDetail,
  ProductFacets,
  ProductQuery,
  SortKey,
} from '@threadkart/shared';
import { titleCase } from '@threadkart/shared';
import { env } from '../../config/env.js';
import type { Queryable } from '../../db/pool.js';
import { TtlCache } from '../../lib/ttlCache.js';
import { buildTsQuery } from './search-text.js';

class Params {
  values: unknown[] = [];
  add(v: unknown): string {
    this.values.push(v);
    return `$${this.values.length}`;
  }
}

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));

// ---------------------------------------------------------------------------
// Product cards
// ---------------------------------------------------------------------------

const CARD_FROM = `
FROM products p
JOIN sellers s ON s.id = p.seller_id AND s.status = 'APPROVED'
JOIN categories c ON c.id = p.category_id
JOIN LATERAL (
  SELECT min(v.base_price)::float8 AS price_min,
         max(v.base_price)::float8 AS price_max,
         max(v.mrp)::float8 AS mrp_max,
         min(v.moq)::float8 AS moq_min,
         coalesce(sum(greatest(i.quantity_on_hand - i.quantity_reserved, 0)), 0)::float8 AS available,
         coalesce(sum(i.low_stock_threshold), 0)::float8 AS low_threshold,
         coalesce(bool_or(EXISTS (SELECT 1 FROM price_tiers t WHERE t.variant_id = v.id)), false) AS has_tiers,
         -- one dot per colour, even when a colour comes in several sizes
         (SELECT json_agg(json_build_object('name', x.colour_name, 'hex', x.colour_hex) ORDER BY x.is_default DESC, x.first_at)
            FROM (SELECT v2.colour_name, v2.colour_hex, bool_or(v2.is_default) AS is_default, min(v2.created_at) AS first_at
                    FROM product_variants v2 WHERE v2.product_id = p.id AND v2.is_active
                   GROUP BY v2.colour_name, v2.colour_hex) x) AS colours
    FROM product_variants v
    LEFT JOIN inventory i ON i.variant_id = v.id
   WHERE v.product_id = p.id AND v.is_active
) agg ON agg.price_min IS NOT NULL
LEFT JOIN LATERAL (
  SELECT pi.url, pi.alt_text FROM product_images pi
   WHERE pi.product_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order LIMIT 1
) img ON true`;

const CARD_COLUMNS = `
  p.id, p.slug, p.name, p.material, p.pattern, p.gsm, p.price_unit, p.is_retail_enabled, p.is_wholesale_enabled,
  p.avg_rating::float8 AS avg_rating, p.review_count, p.published_at,
  c.slug AS category_slug, c.name AS category_name,
  s.slug AS seller_slug, s.business_name AS seller_name, s.display_location,
  agg.price_min, agg.price_max, agg.mrp_max, agg.moq_min, agg.available, agg.low_threshold, agg.has_tiers, agg.colours,
  img.url AS image_url, img.alt_text AS image_alt`;

/* eslint-disable @typescript-eslint/no-explicit-any */
function toCard(r: any): ProductCard {
  const available = num(r.available);
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    material: r.material,
    pattern: r.pattern,
    gsm: r.gsm,
    priceUnit: r.price_unit,
    priceMin: num(r.price_min),
    priceMax: num(r.price_max),
    mrpMax: r.mrp_max === null ? null : num(r.mrp_max),
    moqMin: num(r.moq_min),
    available,
    lowStock: available > 0 && available <= num(r.low_threshold),
    hasTiers: r.has_tiers,
    retail: r.is_retail_enabled,
    wholesale: r.is_wholesale_enabled,
    colours: (r.colours ?? []).slice(0, 8),
    image: r.image_url ? { url: r.image_url, alt: r.image_alt } : null,
    rating: num(r.avg_rating),
    reviewCount: r.review_count,
    publishedAt: new Date(r.published_at).toISOString(),
    category: { slug: r.category_slug, name: r.category_name },
    seller: { slug: r.seller_slug, name: r.seller_name, location: r.display_location },
  };
}

/** Cards for specific ids, returned in the same order as `ids` (hidden products are skipped). */
export async function cardsByIds(db: Queryable, ids: string[]): Promise<ProductCard[]> {
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT ${CARD_COLUMNS} ${CARD_FROM} WHERE p.status = 'ACTIVE' AND p.id = ANY($1::uuid[])`,
    [ids],
  );
  const byId = new Map(rows.map((r) => [r.id, toCard(r)]));
  return ids.map((id) => byId.get(id)).filter((c): c is ProductCard => Boolean(c));
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export interface CategoryContext {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  subtreeIds: number[];
  breadcrumb: { slug: string; name: string }[];
}

export async function categoryContext(db: Queryable, slug: string): Promise<CategoryContext | null> {
  const { rows } = await db.query(
    `WITH RECURSIVE
       target AS (SELECT id, slug, name, description, parent_id FROM categories WHERE slug = $1 AND is_active),
       down AS (SELECT id FROM target UNION ALL SELECT c.id FROM categories c JOIN down d ON c.parent_id = d.id WHERE c.is_active),
       up AS (SELECT id, slug, name, parent_id, 0 AS depth FROM target
              UNION ALL SELECT c.id, c.slug, c.name, c.parent_id, u.depth + 1 FROM categories c JOIN up u ON c.id = u.parent_id)
     SELECT t.id, t.slug, t.name, t.description,
            (SELECT array_agg(id) FROM down) AS subtree,
            (SELECT json_agg(json_build_object('slug', slug, 'name', name) ORDER BY depth DESC) FROM up) AS breadcrumb
       FROM target t`,
    [slug],
  );
  const r = rows[0];
  if (!r) return null;
  return { id: r.id, slug: r.slug, name: r.name, description: r.description, subtreeIds: r.subtree, breadcrumb: r.breadcrumb };
}

export async function categoryTree(db: Queryable): Promise<CategoryNode[]> {
  const { rows } = await db.query<{ id: number; parent_id: number | null; slug: string; name: string; description: string | null; own: number }>(
    `SELECT c.id, c.parent_id, c.slug, c.name, c.description,
            (SELECT count(*)::int FROM products p JOIN sellers s ON s.id = p.seller_id AND s.status = 'APPROVED'
              WHERE p.category_id = c.id AND p.status = 'ACTIVE') AS own
       FROM categories c WHERE c.is_active ORDER BY c.sort_order, c.name`,
  );
  const nodes = new Map<number, CategoryNode & { parentId: number | null }>();
  for (const r of rows) nodes.set(r.id, { slug: r.slug, name: r.name, description: r.description, productCount: r.own, children: [], parentId: r.parent_id });
  const roots: CategoryNode[] = [];
  for (const n of nodes.values()) {
    const parent = n.parentId === null ? undefined : nodes.get(n.parentId);
    if (parent) parent.children.push(n);
    else roots.push(n);
  }
  const total = (n: CategoryNode): number => (n.productCount += n.children.reduce((s, c) => s + total(c), 0));
  roots.forEach(total);
  const strip = (n: CategoryNode & { parentId?: number | null }): CategoryNode => ({
    slug: n.slug, name: n.name, description: n.description, productCount: n.productCount, children: n.children.map(strip),
  });
  return roots.map(strip);
}

// ---------------------------------------------------------------------------
// Search / listing
// ---------------------------------------------------------------------------

const ORDER_BY: Record<SortKey, string> = {
  relevance: 'rank DESC, pop_score DESC, p.published_at DESC, p.id',
  popular: 'pop_score DESC, p.published_at DESC, p.id',
  newest: 'p.published_at DESC, p.id',
  price_asc: 'agg.price_min ASC, p.id',
  price_desc: 'agg.price_min DESC, p.id',
};

/**
 * Popularity comes from the product_popularity materialised view (30-day weighted interactions),
 * refreshed every few minutes by lib/popularity.ts, instead of being counted per request.
 */
const popularityScore = () => `coalesce(pop.${env.includeSyntheticEvents ? 'score30_all' : 'score30_real'}, 0)`;
const POPULARITY_JOIN = 'LEFT JOIN product_popularity pop ON pop.product_id = p.id';

/**
 * Joins needed only to decide *which* products match and in what order. Full cards (colours,
 * images, tiers) are built afterwards for the one page of ids, not for every match.
 */
const MATCH_FROM = `
FROM products p
JOIN sellers s ON s.id = p.seller_id AND s.status = 'APPROVED'
JOIN categories c ON c.id = p.category_id`;
const HAS_ACTIVE_VARIANT = 'EXISTS (SELECT 1 FROM product_variants av WHERE av.product_id = p.id AND av.is_active)';
/** Price / minimum order / stock per product, joined only when a filter or sort needs them. */
const MATCH_AGG = `
JOIN LATERAL (
  SELECT min(v.base_price)::float8 AS price_min, min(v.moq)::float8 AS moq_min,
         coalesce(sum(greatest(i.quantity_on_hand - i.quantity_reserved, 0)), 0)::float8 AS available
    FROM product_variants v LEFT JOIN inventory i ON i.variant_id = v.id
   WHERE v.product_id = p.id AND v.is_active
) agg ON agg.price_min IS NOT NULL`;

/**
 * Ranking a page, counting results and facet counts all touch every matching product, so the
 * ordered ids, totals and facets are cached for CATALOGUE_CACHE_SECONDS (default 60). Product
 * cards (price, stock, visibility) are always built live from those ids.
 */
const totalsCache = new TtlCache<number>(env.CATALOGUE_CACHE_SECONDS * 1000);
const facetsCache = new TtlCache<{ facets: ProductFacets; count: number }>(env.CATALOGUE_CACHE_SECONDS * 1000);
const pageCache = new TtlCache<string[]>(env.CATALOGUE_CACHE_SECONDS * 1000, 2000);

/** Everything that changes which products match (not paging or sort order). */
function filterKey(q: ProductQuery, categoryIds: number[] | null, mode: MatchMode): string {
  const { page: _page, pageSize: _size, sort: _sort, ...filters } = q;
  return JSON.stringify([filters, categoryIds, mode]);
}

const needsAgg = (q: ProductQuery, sort?: SortKey) =>
  q.priceMin !== undefined || q.priceMax !== undefined || q.moqMax !== undefined || Boolean(q.inStock) || sort === 'price_asc' || sort === 'price_desc';

/** FROM + the extra condition that replaces the aggregate when it isn't joined. */
function matchSource(q: ProductQuery, sort?: SortKey): { from: string; where: string[] } {
  return needsAgg(q, sort) ? { from: `${MATCH_FROM} ${MATCH_AGG}`, where: [] } : { from: MATCH_FROM, where: [HAS_ACTIVE_VARIANT] };
}

interface BuiltFilters {
  where: string[]; // conditions on p / s / c / agg
  /** Relevance expression. A function so its bind parameters are only added when used. */
  rank: () => string;
}

export type MatchMode = 'exact' | 'fuzzy' | 'any';

/**
 * Text + category conditions shared by the listing and its facets.
 *   exact : every word (or a synonym) appears in name/material/pattern/description
 *   fuzzy : trigram similarity to name, seller or category (catches typos)
 *   any   : at least one word matches
 */
function baseConditions(params: Params, q: ProductQuery, categoryIds: number[] | null, mode: MatchMode, restrictIds?: string[], alsoIds?: string[]): BuiltFilters {
  const where = [`p.status = 'ACTIVE'`];
  if (restrictIds) where.push(`p.id = ANY(${params.add(restrictIds)}::uuid[])`);
  let rank = () => '0';
  if (categoryIds) where.push(`p.category_id = ANY(${params.add(categoryIds)}::int[])`);
  const text = q.q;
  if (text) {
    const ts = mode === 'fuzzy' ? null : buildTsQuery(text, mode === 'exact' ? 'strict' : 'relaxed');
    if (ts) {
      const tsParam = params.add(ts);
      where.push(orAlso(`p.search_tsv @@ to_tsquery('english', ${tsParam})`, params, alsoIds));
      rank = () => `(ts_rank_cd(p.search_tsv, to_tsquery('english', ${tsParam})) + word_similarity(${params.add(text)}::text, p.name))`;
    } else {
      const raw = params.add(text);
      // Three index-friendly lookups instead of one OR (which forced a full scan with a similarity
      // call per row): names via the trigram index (`<%`, threshold 0.5 set in db/pool.ts), plus
      // listings of sellers or categories whose names are close to the query.
      where.push(
        orAlso(
          `p.id IN (SELECT fp.id FROM products fp WHERE ${raw}::text <% fp.name
         UNION SELECT fp.id FROM products fp WHERE fp.seller_id IN (SELECT fs.id FROM sellers fs WHERE word_similarity(${raw}::text, fs.business_name) >= 0.6)
         UNION SELECT fp.id FROM products fp WHERE fp.category_id IN (SELECT fc.id FROM categories fc WHERE word_similarity(${raw}::text, fc.name) >= 0.6))`,
          params,
          alsoIds,
        ),
      );
      rank = () => `greatest(word_similarity(${raw}::text, p.name), word_similarity(${raw}::text, s.business_name), word_similarity(${raw}::text, c.name))`;
    }
  }
  return { where, rank };
}

function refinementConditions(params: Params, q: ProductQuery): string[] {
  const w: string[] = [];
  if (q.material) w.push(`p.material = ANY(${params.add(q.material)}::text[])`);
  if (q.pattern) w.push(`p.pattern = ANY(${params.add(q.pattern)}::text[])`);
  if (q.seller) w.push(`s.slug = ANY(${params.add(q.seller)}::text[])`);
  if (q.usage) w.push(`p.usage_tags && ${params.add(q.usage)}::text[]`);
  if (q.occasion) w.push(`p.occasion_tags && ${params.add(q.occasion)}::text[]`);
  if (q.colour) {
    w.push(`EXISTS (SELECT 1 FROM product_variants cv WHERE cv.product_id = p.id AND cv.is_active AND cv.colour_family = ANY(${params.add(q.colour)}::text[]))`);
  }
  if (q.priceMin !== undefined) w.push(`agg.price_min >= ${params.add(q.priceMin)}`);
  if (q.priceMax !== undefined) w.push(`agg.price_min <= ${params.add(q.priceMax)}`);
  if (q.widthMin !== undefined || q.widthMax !== undefined) {
    w.push(`EXISTS (SELECT 1 FROM product_variants wv WHERE wv.product_id = p.id AND wv.is_active
              AND wv.width_inches >= ${params.add(q.widthMin ?? 0)} AND wv.width_inches <= ${params.add(q.widthMax ?? 1000)})`);
  }
  if (q.gsmMin !== undefined) w.push(`p.gsm >= ${params.add(q.gsmMin)}`);
  if (q.gsmMax !== undefined) w.push(`p.gsm <= ${params.add(q.gsmMax)}`);
  if (q.moqMax !== undefined) w.push(`agg.moq_min <= ${params.add(q.moqMax)}`);
  if (q.inStock) w.push('agg.available > 0');
  if (q.channel === 'retail') w.push('p.is_retail_enabled');
  if (q.channel === 'wholesale') w.push('p.is_wholesale_enabled');
  return w;
}

/** `cond OR p.id = ANY(alsoIds)`: lets facets cover products found by visual text search too (Option 2A). */
function orAlso(cond: string, params: Params, alsoIds?: string[]): string {
  return alsoIds?.length ? `(${cond} OR p.id = ANY(${params.add(alsoIds)}::uuid[]))` : cond;
}

/**
 * Every matching product id in ranking order (no paging), at most `cap`. Same conditions and order as
 * listProducts. Used by hybrid search (hybrid-search.ts) to fuse keyword and visual rankings.
 */
export async function rankedIds(db: Queryable, q: ProductQuery, categoryIds: number[] | null, mode: MatchMode, cap: number, restrictIds?: string[]): Promise<string[]> {
  const params = new Params();
  const sort: SortKey = q.sort ?? (q.q ? 'relevance' : 'popular');
  const base = baseConditions(params, q, categoryIds, mode, restrictIds);
  const src = matchSource(q, sort);
  const where = [...base.where, ...src.where, ...refinementConditions(params, q)];
  const limit = params.add(cap);
  const { rows } = await db.query<{ id: string }>(
    `SELECT p.id, ${base.rank()} AS rank, ${popularityScore()} AS pop_score
       ${src.from}
       ${POPULARITY_JOIN}
      WHERE ${where.join(' AND ')}
      ORDER BY ${ORDER_BY[sort]}
      LIMIT ${limit}`,
    params.values,
  );
  return rows.map((r) => r.id);
}

export async function listProducts(
  db: Queryable,
  q: ProductQuery,
  categoryIds: number[] | null,
  mode: MatchMode = 'exact',
  restrictIds?: string[],
): Promise<{ items: ProductCard[]; total: number }> {
  const params = new Params();
  const sort: SortKey = q.sort ?? (q.q ? 'relevance' : 'popular');
  const base = baseConditions(params, q, categoryIds, mode, restrictIds);
  const src = matchSource(q, sort);
  const where = [...base.where, ...src.where, ...refinementConditions(params, q)];
  const limit = params.add(q.pageSize);
  const offset = params.add((q.page - 1) * q.pageSize);
  const findIds = async () =>
    (
      await db.query<{ id: string }>(
        `SELECT p.id, ${base.rank()} AS rank, ${popularityScore()} AS pop_score
           ${src.from}
           ${POPULARITY_JOIN}
          WHERE ${where.join(' AND ')}
          ORDER BY ${ORDER_BY[sort]}
          LIMIT ${limit} OFFSET ${offset}`,
        params.values,
      )
    ).rows.map((r) => r.id);
  // The ordered page of ids may be up to a minute old; the cards built from it are always live.
  const ids = restrictIds ? await findIds() : await pageCache.get(JSON.stringify([filterKey(q, categoryIds, mode), sort, q.page, q.pageSize]), findIds);
  const items = await cardsByIds(db, ids);
  // A short first page *is* the total. Otherwise count separately (cached briefly: see totalsCache).
  const total =
    q.page === 1 && ids.length < q.pageSize
      ? ids.length
      : restrictIds
        ? await countProducts(db, q, categoryIds, mode, restrictIds)
        : !refinementConditions(new Params(), q).length
          ? (await facetsAndCount(db, q, categoryIds, mode)).count // same set as the facets: one query for both
          : await totalsCache.get(filterKey(q, categoryIds, mode), () => countProducts(db, q, categoryIds, mode));
  return { items, total };
}

/** Progressive matching: exact words -> typo-tolerant -> any word. Stops at the first that finds something. */
export async function searchProgressive(db: Queryable, q: ProductQuery, categoryIds: number[] | null): Promise<{ items: ProductCard[]; total: number; mode: MatchMode }> {
  const result = await listProducts(db, q, categoryIds, 'exact');
  if (!q.q || result.total > 0) return { ...result, mode: 'exact' };
  for (const next of ['fuzzy', 'any'] as const) {
    if (next === 'any' && !q.q.trim().includes(' ')) break;
    const attempt = await listProducts(db, q, categoryIds, next);
    if (attempt.total > 0) return { ...attempt, mode: next };
  }
  return { ...result, mode: 'exact' };
}

async function countProducts(db: Queryable, q: ProductQuery, categoryIds: number[] | null, mode: MatchMode, restrictIds?: string[]): Promise<number> {
  const params = new Params();
  const base = baseConditions(params, q, categoryIds, mode, restrictIds);
  const src = matchSource(q);
  const where = [...base.where, ...src.where, ...refinementConditions(params, q)];
  const { rows } = await db.query(`SELECT count(*)::int AS n ${src.from} WHERE ${where.join(' AND ')}`, params.values);
  return rows[0].n;
}

/**
 * Facet counts over the text/category result set (before material/colour/etc.
 * refinements), so users can see what else is available and widen their filters.
 */
export async function facets(db: Queryable, q: ProductQuery, categoryIds: number[] | null, mode: MatchMode, alsoIds?: string[]): Promise<ProductFacets> {
  return (await facetsAndCount(db, q, categoryIds, mode, alsoIds)).facets;
}

/** Facets depend only on the text/category part of the query; `count` is the size of that set. */
function facetsAndCount(db: Queryable, q: ProductQuery, categoryIds: number[] | null, mode: MatchMode, alsoIds?: string[]) {
  const key = JSON.stringify(alsoIds?.length ? [q.q ?? null, categoryIds, mode, alsoIds] : [q.q ?? null, categoryIds, mode]);
  return facetsCache.get(key, () => computeFacets(db, q, categoryIds, mode, alsoIds));
}

async function computeFacets(db: Queryable, q: ProductQuery, categoryIds: number[] | null, mode: MatchMode, alsoIds?: string[]): Promise<{ facets: ProductFacets; count: number }> {
  const params = new Params();
  const base = baseConditions(params, q, categoryIds, mode, undefined, alsoIds);
  const { rows } = await db.query(
    `WITH base AS (
       SELECT p.id, p.material, p.pattern, p.gsm, s.slug AS seller_slug, s.business_name ${MATCH_FROM}
        WHERE ${[...base.where, HAS_ACTIVE_VARIANT].join(' AND ')}
     ),
     vars AS (SELECT v.product_id, v.colour_family, v.base_price, v.width_inches FROM product_variants v JOIN base b ON b.id = v.product_id WHERE v.is_active)
     SELECT
       (SELECT count(*)::int FROM base) AS total,
       (SELECT coalesce(json_agg(x ORDER BY x.count DESC, x.value), '[]') FROM (SELECT material AS value, count(*)::int AS count FROM base GROUP BY material) x) AS materials,
       (SELECT coalesce(json_agg(x ORDER BY x.count DESC, x.value), '[]') FROM (SELECT pattern AS value, count(*)::int AS count FROM base GROUP BY pattern) x) AS patterns,
       (SELECT coalesce(json_agg(x ORDER BY x.count DESC, x.value), '[]') FROM (SELECT colour_family AS value, count(*)::int AS count FROM (SELECT DISTINCT colour_family, product_id FROM vars WHERE colour_family IS NOT NULL) d GROUP BY colour_family) x) AS colours,
       (SELECT coalesce(json_agg(x ORDER BY x.count DESC, x.label), '[]') FROM (SELECT seller_slug AS value, business_name AS label, count(*)::int AS count FROM base GROUP BY seller_slug, business_name) x) AS sellers,
       (SELECT json_build_object('min', min(base_price)::float8, 'max', max(base_price)::float8) FROM vars) AS price,
       (SELECT json_build_object('min', min(gsm), 'max', max(gsm)) FROM base WHERE gsm IS NOT NULL) AS gsm,
       (SELECT coalesce(json_agg(DISTINCT width_inches::float8 ORDER BY width_inches::float8), '[]') FROM vars WHERE width_inches IS NOT NULL) AS widths`,
    params.values,
  );
  const r = rows[0];
  const label = (arr: { value: string; count: number }[]) => arr.map((x) => ({ ...x, label: titleCase(x.value) }));
  const facets: ProductFacets = {
    materials: label(r.materials),
    patterns: label(r.patterns),
    colours: label(r.colours),
    sellers: r.sellers,
    price: r.price?.min === null ? null : r.price,
    gsm: r.gsm?.min === null ? null : r.gsm,
    widths: r.widths,
  };
  return { facets, count: r.total };
}

// ---------------------------------------------------------------------------
// Product detail
// ---------------------------------------------------------------------------

export async function productDetail(db: Queryable, id: string): Promise<ProductDetail | null> {
  const { rows } = await db.query(
    `SELECT p.*, p.avg_rating::float8 AS avg_rating_f,
            c.slug AS category_slug,
            s.slug AS seller_slug, s.business_name, s.seller_type, s.display_location, s.description AS seller_description,
            s.approved_at AS seller_since
       FROM products p
       JOIN sellers s ON s.id = p.seller_id AND s.status = 'APPROVED'
       JOIN categories c ON c.id = p.category_id
      WHERE p.id = $1 AND p.status = 'ACTIVE'`,
    [id],
  );
  const p = rows[0];
  if (!p) return null;

  const [fibres, variants, images, cat] = await Promise.all([
    db.query(`SELECT fibre, percentage::float8 AS percentage FROM product_fibres WHERE product_id = $1 ORDER BY percentage DESC, fibre`, [id]),
    db.query(
      `SELECT v.*, greatest(coalesce(i.quantity_on_hand - i.quantity_reserved, 0), 0)::float8 AS available,
              coalesce(i.low_stock_threshold, 0)::float8 AS low_threshold,
              coalesce((SELECT json_agg(json_build_object('minQuantity', t.min_quantity::float8, 'unitPrice', t.unit_price::float8) ORDER BY t.min_quantity)
                          FROM price_tiers t WHERE t.variant_id = v.id), '[]') AS tiers
         FROM product_variants v LEFT JOIN inventory i ON i.variant_id = v.id
        WHERE v.product_id = $1 AND v.is_active
        ORDER BY v.is_default DESC, v.created_at`,
      [id],
    ),
    db.query(`SELECT url, alt_text, variant_id FROM product_images WHERE product_id = $1 ORDER BY is_primary DESC, sort_order`, [id]),
    categoryContext(db, p.category_slug),
  ]);
  if (!variants.rows.length) return null;

  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    description: p.description,
    material: p.material,
    pattern: p.pattern,
    weaveType: p.weave_type,
    texture: p.texture,
    gsm: p.gsm,
    usageTags: p.usage_tags,
    occasionTags: p.occasion_tags,
    priceUnit: p.price_unit,
    retail: p.is_retail_enabled,
    wholesale: p.is_wholesale_enabled,
    careInstructions: p.care_instructions,
    shippingInfo: p.shipping_info,
    rating: num(p.avg_rating_f),
    reviewCount: p.review_count,
    publishedAt: new Date(p.published_at).toISOString(),
    fibres: fibres.rows,
    variants: variants.rows.map((v) => ({
      id: v.id,
      sku: v.sku,
      colourName: v.colour_name,
      colourHex: v.colour_hex,
      colourFamily: v.colour_family,
      designName: v.design_name,
      sizeLabel: v.size_label,
      widthInches: v.width_inches === null ? null : num(v.width_inches),
      packLabel: v.pack_label,
      price: num(v.base_price),
      mrp: v.mrp === null ? null : num(v.mrp),
      moq: num(v.moq),
      qtyStep: num(v.qty_step),
      available: num(v.available),
      lowStock: num(v.available) > 0 && num(v.available) <= num(v.low_threshold),
      isDefault: v.is_default,
      swatchPrice: v.swatch_price === null ? null : num(v.swatch_price),
      tiers: v.tiers,
    })),
    images: images.rows.map((i) => ({ url: i.url, alt: i.alt_text, variantId: i.variant_id })),
    category: { slug: p.category_slug, name: cat!.name, breadcrumb: cat!.breadcrumb },
    seller: {
      slug: p.seller_slug,
      name: p.business_name,
      type: p.seller_type,
      location: p.display_location,
      description: p.seller_description,
      since: new Date(p.seller_since ?? p.created_at).toISOString(),
    },
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
