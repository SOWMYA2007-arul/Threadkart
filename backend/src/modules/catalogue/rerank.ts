/**
 * Option 2C: re-ranking the top search results with catalogue facts.
 *
 * The first-stage ranking (keyword + visual fusion for text, CLIP similarity for photos) decides WHICH
 * products are candidates. Re-ranking then re-orders the top of that list with what the shopper asked
 * for and what the catalogue knows about each product:
 *
 *   final = weighted mean of the AVAILABLE components (adapted from StyleFindAI's hybrid ranking)
 *     base    : the first-stage order, mapped to [0, 1]
 *     garment : the product is the kind of garment the words name ("kurti" -> kurtis / men's kurtas), or,
 *               for a cloth request ("blue floral fabric"), the product is a fabric rather than a garment
 *     colour  : the product has a variant in a colour the words name; for a photo without colour words,
 *               how much of the photo's colour palette the product's colours cover
 *     pattern : the product's pattern is the one the words name (another print counts half)
 *
 * A component that doesn't apply (no colour words, no garment words, ...) is left out and the remaining
 * weights are re-normalised, so missing information is never a penalty, and a query with no such words
 * keeps its first-stage order exactly. Each result gets up to two short, true reasons ("Kurta", "Blue").
 * Pure functions: the routes and the evaluation scripts use the same code.
 */
import type { Queryable } from '../../db/pool.js';

export interface Wanted {
  colours: string[];
  patterns: string[];
  garments: string[];
  fabric: boolean;
}

export interface Facts {
  pattern: string;
  families: string[];
  category: string;
  parentCategory: string | null;
}

export type Weights = { base: number; garment: number; colour: number; pattern: number };
/** Text search: the garment type matters most ("green kurti" must prefer kurtis over salwar suits). */
export const TEXT_WEIGHTS: Weights = { base: 0.6, garment: 0.2, colour: 0.12, pattern: 0.08 };
/** Photo search: the photo stays dominant (StyleFindAI's 0.65 / 0.15 / 0.10 / 0.10). */
export const PHOTO_WEIGHTS: Weights = { base: 0.65, garment: 0.1, colour: 0.15, pattern: 0.1 };
/** Only the top of the first-stage list is re-ordered; the tail keeps its order. */
export const RERANK_TOP = 60;

/** Which categories (or their parents) count as each garment kind. Anything else is cloth / home textiles. */
export const GARMENT_CATEGORIES: Record<string, string[]> = {
  KURTA: ['kurtis', 'mens-kurtas'],
  DRESS: ['dresses'],
  SAREE: ['sarees', 'saree-materials'],
  LEHENGA: ['lehenga-cholis'],
  BLOUSE: ['blouses'],
  TOP: ['tops', 'tshirts', 'co-ord-sets'],
  SHIRT: ['tshirts', 'tops', 'shirting'], // no stitched shirts in the catalogue: shirting fabric is what "shirt" finds
  SALWAR_SUIT: ['salwar-suits', 'anarkali-suits', 'dress-materials'],
  DUPATTA: ['dupattas'],
  NIGHTWEAR: ['nightwear', 'nighties', 'night-suits'],
};
/** Ready-made garment departments: a product under none of these is cloth (fabric by the metre, home textiles). */
const GARMENT_TREES = new Set(['womens-ethnic', 'womens-western', 'mens-wear', 'nightwear', ...Object.values(GARMENT_CATEGORIES).flat()]);
const PRINTS = new Set(['FLORAL', 'ETHNIC', 'PAISLEY', 'GEOMETRIC', 'ABSTRACT', 'POLKA']);
const LABEL: Record<string, string> = { KURTA: 'Kurta', DRESS: 'Dress', SAREE: 'Saree', LEHENGA: 'Lehenga', BLOUSE: 'Blouse', TOP: 'Top', SHIRT: 'Shirt', SALWAR_SUIT: 'Salwar suit', DUPATTA: 'Dupatta', NIGHTWEAR: 'Nightwear' };
const title = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

export const hasWants = (w: Wanted | null | undefined): w is Wanted => Boolean(w && (w.colours.length || w.patterns.length || w.garments.length || w.fabric));

const inCats = (f: Facts, slugs: string[]) => slugs.includes(f.category) || (f.parentCategory !== null && slugs.includes(f.parentCategory));
const isCloth = (f: Facts) => !GARMENT_TREES.has(f.category) && !(f.parentCategory && GARMENT_TREES.has(f.parentCategory));

/** Component scores in [0, 1], or null when the component doesn't apply. Plus the reasons it can honestly give. */
export function components(f: Facts | undefined, want: Wanted, palette?: { family: string; share: number }[]): { garment: number | null; colour: number | null; pattern: number | null; reasons: string[] } {
  const reasons: string[] = [];
  if (!f) return { garment: null, colour: null, pattern: null, reasons };
  let garment: number | null = null;
  if (want.garments.length) {
    const hit = want.garments.find((g) => inCats(f, GARMENT_CATEGORIES[g] ?? []));
    garment = hit ? 1 : 0;
    if (hit) reasons.push(LABEL[hit] ?? title(hit));
  } else if (want.fabric) {
    garment = isCloth(f) ? 1 : 0;
    if (garment) reasons.push('Fabric');
  }
  let colour: number | null = null;
  if (want.colours.length) {
    const hit = want.colours.find((c) => f.families.includes(c));
    colour = hit ? 1 : 0;
    if (hit) reasons.push(title(hit));
  } else if (palette?.length && f.families.length) {
    const total = palette.reduce((s, c) => s + c.share, 0) || 1;
    colour = palette.filter((c) => f.families.includes(c.family)).reduce((s, c) => s + c.share, 0) / total;
    if (colour >= 0.5) reasons.push('Similar colours');
  }
  let pattern: number | null = null;
  if (want.patterns.length) {
    pattern = want.patterns.includes(f.pattern) ? 1 : want.patterns.some((p) => PRINTS.has(p)) && PRINTS.has(f.pattern) ? 0.5 : 0;
    if (pattern === 1) reasons.push(title(f.pattern));
  }
  return { garment, colour, pattern, reasons: reasons.slice(0, 2) };
}

/**
 * Re-orders `ids` (best first). `base(i)` is the first-stage score of position i in [0, 1]. Returns the new order
 * and reasons per id. With nothing to re-rank by (no wanted attributes and no palette), the order is unchanged.
 */
export function rerank(
  ids: string[],
  facts: Map<string, Facts>,
  want: Wanted,
  weights: Weights,
  base: (i: number) => number,
  palette?: { family: string; share: number }[],
): { ids: string[]; reasons: Map<string, string[]> } {
  const top = ids.slice(0, RERANK_TOP);
  const scored = top.map((id, i) => {
    const c = components(facts.get(id), want, palette);
    const parts: [number, number][] = [[weights.base, base(i)]];
    if (c.garment !== null) parts.push([weights.garment, c.garment]);
    if (c.colour !== null) parts.push([weights.colour, c.colour]);
    if (c.pattern !== null) parts.push([weights.pattern, c.pattern]);
    const w = parts.reduce((s, [k]) => s + k, 0) || 1;
    return { id, i, score: parts.reduce((s, [k, v]) => s + k * v, 0) / w, reasons: c.reasons };
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return { ids: [...scored.map((s) => s.id), ...ids.slice(RERANK_TOP)], reasons: new Map(scored.map((s) => [s.id, s.reasons])) };
}

/** First-stage position -> [0, 1]: rank-based (for fused text results, which have no comparable scores). */
export const rankBase = (n: number) => (i: number) => (n <= 1 ? 1 : 1 - i / (n - 1));

/**
 * Similarity drop (below the best result) that counts as "fully worse" for photo re-ranking. A fixed scale, not
 * best-to-worst of the list, so a tiny difference stays a near-tie however short the list is. First guess for
 * CLIP cosine scores; measured with backend/scripts/eval-photo-text.ts.
 */
export const SCORE_SPREAD = 0.2;

/** First-stage similarity -> [0, 1] (photo search): the best result = 1, SCORE_SPREAD lower or worse = 0. */
export function scoreBase(scores: number[], spread = SCORE_SPREAD): (i: number) => number {
  const best = Math.max(...scores);
  return (i) => Math.max(0, 1 - (best - scores[i]!) / spread);
}

/** Option 2D: which of `ids` have an active variant in one of `families`. Read-only. */
export async function withColours(db: Queryable, ids: string[], families: string[]): Promise<Set<string>> {
  if (!ids.length || !families.length) return new Set();
  const { rows } = await db.query<{ product_id: string }>(
    `SELECT DISTINCT product_id FROM product_variants WHERE product_id = ANY($1::uuid[]) AND is_active AND colour_family = ANY($2::text[])`,
    [ids, families],
  );
  return new Set(rows.map((r) => r.product_id));
}

/**
 * Option 2D: per product, its first photo of a variant in one of `families` (the catalogue keeps one photo per colour),
 * so a card for "lehenga in red" shows the red one. Products without such a photo are absent. Read-only.
 */
export async function colourImages(db: Queryable, productIds: string[], families: string[]): Promise<Map<string, { url: string; alt: string | null; imageIds: Set<string> }>> {
  if (!productIds.length || !families.length) return new Map();
  const { rows } = await db.query<{ id: string; product_id: string; url: string; alt_text: string | null }>(
    `SELECT pi.id, pi.product_id, pi.url, pi.alt_text FROM product_images pi JOIN product_variants v ON v.id = pi.variant_id
      WHERE pi.product_id = ANY($1::uuid[]) AND v.is_active AND v.colour_family = ANY($2::text[])
      ORDER BY pi.product_id, pi.sort_order, pi.id`,
    [productIds, families],
  );
  const out = new Map<string, { url: string; alt: string | null; imageIds: Set<string> }>();
  for (const r of rows) {
    const cur = out.get(r.product_id);
    if (cur) cur.imageIds.add(r.id);
    else out.set(r.product_id, { url: r.url, alt: r.alt_text, imageIds: new Set([r.id]) });
  }
  return out;
}

/** Pattern, active colour families and category (with parent) for re-ranking. Read-only. */
export async function rerankFacts(db: Queryable, ids: string[]): Promise<Map<string, Facts>> {
  if (!ids.length) return new Map();
  const { rows } = await db.query<{ id: string } & Facts>(
    `SELECT p.id, p.pattern, c.slug AS category, pc.slug AS "parentCategory",
            coalesce(array_agg(DISTINCT v.colour_family) FILTER (WHERE v.colour_family IS NOT NULL), '{}') AS families
       FROM products p
       JOIN categories c ON c.id = p.category_id
       LEFT JOIN categories pc ON pc.id = c.parent_id
       LEFT JOIN product_variants v ON v.product_id = p.id AND v.is_active
      WHERE p.id = ANY($1::uuid[])
      GROUP BY p.id, c.slug, pc.slug`,
    [ids],
  );
  return new Map(rows.map(({ id, ...f }) => [id, f]));
}
