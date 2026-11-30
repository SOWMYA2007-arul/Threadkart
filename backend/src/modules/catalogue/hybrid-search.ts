/**
 * Hybrid text search (Option 2A): keyword matching + CLIP text-to-image matching, fused by rank.
 *
 *   "pink dress with small flowers"
 *     ├─ keyword search (unchanged: full-text + Indian spelling synonyms, then typo-tolerant, then any word)
 *     └─ AI service /v1/text-search: the text is embedded with the image model's text tower and compared
 *        with the stored product IMAGE embeddings, so products that *look* like the description are found
 *        even when the words are not in the listing.
 *   → Reciprocal Rank Fusion (RRF): score = Σ weight / (60 + rank). Products found by both rise to the top.
 *
 * Why the visual side is weighted lower (0.5) when the keyword search found exact matches: CLIP's text
 * side is weak on named Indian textiles ("kanjivaram", "chikankari"). With weight 0.5, the best visual-only
 * product scores like a keyword result at rank ~60, so exact word matches stay first and are merely
 * re-ordered by visual agreement. When keywords found only fuzzy/any-word matches or nothing, the visual
 * side gets equal weight.
 *
 * Read-only: both sides only read. If the AI service is slow, down or has no CLIP text side, the search
 * silently falls back to keyword results (and stops asking for 30 s), so text search never breaks.
 * Category and every filter (price, stock, colour, material, ...) apply to visual matches too.
 */
import type { ProductCard, ProductQuery } from '@threadkart/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import type { Queryable } from '../../db/pool.js';
import { aiRequest } from '../../lib/aiClient.js';
import { TtlCache } from '../../lib/ttlCache.js';
import { cardsByIds, rankedIds, searchProgressive, type MatchMode } from './catalogue.repo.js';
import { colourImages, hasWants, rankBase, rerank, rerankFacts, RERANK_TOP, TEXT_WEIGHTS, withColours, type Wanted } from './rerank.js';
import { normalizeQuery } from './search-text.js';

export const RRF_K = 60;
/** Upper bound on keyword matches considered for fusion (the catalogue is far smaller today). */
export const FUSION_CAP = 1000;
const RETRY_AFTER_MS = 30_000;

export interface VisualHit {
  productId: string;
  score: number;
}

/** Visual matches plus what the words ask for (Option 2C: colour / pattern / kind of garment / cloth). */
export interface VisualText {
  hits: VisualHit[];
  understood: Wanted | null;
}

export interface HybridResult {
  items: ProductCard[];
  total: number;
  mode: MatchMode;
  /** Products in the result that only the visual side found (0 when visual search was not used). */
  visualMatches: number;
  /** Visual candidates (before filters), for facet counts. Empty when visual search was not used. */
  visualIds: string[];
  /** Option 2D: the words named a colour, so only products in it are kept (relaxed: none was, so all are kept). */
  colourFilter: { colours: string[]; relaxed: boolean } | null;
}

/** Products ranked by both lists rise; ties keep keyword order, then visual order (stable, deterministic). */
export function fuseRanks(keyword: string[], visual: string[], visualWeight: number, k = RRF_K): string[] {
  const score = new Map<string, number>();
  const pos = new Map<string, number>();
  keyword.forEach((id, i) => {
    score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1));
    if (!pos.has(id)) pos.set(id, i);
  });
  visual.forEach((id, i) => {
    score.set(id, (score.get(id) ?? 0) + visualWeight / (k + i + 1));
    if (!pos.has(id)) pos.set(id, keyword.length + i);
  });
  return [...score.keys()].sort((a, b) => score.get(b)! - score.get(a)! || pos.get(a)! - pos.get(b)!);
}

export function visualWeightFor(mode: MatchMode, keywordCount: number): number {
  return keywordCount > 0 && mode === 'exact' ? 0.5 : 1;
}

// ---------------------------------------------------------------------------- visual side

const visualCache = new TtlCache<VisualText>(5 * 60_000, 500);
let retryAt = 0;

/** Visual matches for a query, or null when unavailable (disabled, AI down, no CLIP text side). Cached 5 min. */
export async function visualTextHits(text: string): Promise<VisualText | null> {
  if (!env.textVisualSearch || !env.aiServiceToken || Date.now() < retryAt) return null;
  const key = normalizeQuery(text);
  if (!key) return null;
  try {
    return await visualCache.get(key, async () => {
      const r = await aiRequest<{ results: { productId: string; score: number }[]; understood?: Wanted }>('/v1/text-search', {
        json: { q: text, limit: env.TEXT_VISUAL_LIMIT },
        timeoutMs: env.TEXT_VISUAL_TIMEOUT_MS,
      });
      return { hits: r.results.map((x) => ({ productId: x.productId, score: x.score })), understood: r.understood ?? null };
    });
  } catch (err) {
    retryAt = Date.now() + RETRY_AFTER_MS; // failures are not cached; just stop asking for a while
    logger.warn({ err: (err as Error).message }, 'visual text search unavailable; keyword results only');
    return null;
  }
}

/** Test hook: forget cached visual results and the back-off. */
export function resetVisualTextSearch(): void {
  visualCache.clear();
  retryAt = 0;
}

// ---------------------------------------------------------------------------- fused search

const fusedCache = new TtlCache<{ ids: string[]; mode: MatchMode; visualOnly: number; visualIds: string[]; colourFilter: HybridResult['colourFilter'] }>(env.CATALOGUE_CACHE_SECONDS * 1000, 500);

const usesVisual = (q: ProductQuery) => Boolean(q.q) && (q.sort === undefined || q.sort === 'relevance');

export async function hybridSearch(db: Queryable, q: ProductQuery, categoryIds: number[] | null, opts: { rerank?: boolean; colourFilter?: boolean } = {}): Promise<HybridResult> {
  const keywordOnly = async (): Promise<HybridResult> => ({ ...(await searchProgressive(db, q, categoryIds)), visualMatches: 0, visualIds: [], colourFilter: null });
  if (!usesVisual(q)) return keywordOnly();
  const vt = await visualTextHits(q.q!);
  const visual = vt?.hits;
  if (!visual?.length) return keywordOnly();
  const reorder = (opts.rerank ?? env.searchRerank) && hasWants(vt!.understood);
  // Option 2D: "lehenga in red" keeps only products that come in red, unless the shopper chose colours themselves
  // (the Colour filter) or asked to see all colours.
  const wantColours = vt!.understood?.colours ?? [];
  const filterColour = (opts.colourFilter ?? env.textColourFilter) && wantColours.length > 0 && !q.colour?.length && !q.anyColour;

  const { page: _p, pageSize: _s, ...filters } = q;
  const fused = await fusedCache.get(JSON.stringify([filters, categoryIds, visual.map((v) => v.productId), reorder, filterColour && wantColours]), async () => {
    // Keyword side: the same progressive modes as before (exact -> typo-tolerant -> any word).
    let mode: MatchMode = 'exact';
    let keyword = await rankedIds(db, q, categoryIds, 'exact', FUSION_CAP);
    if (!keyword.length) {
      for (const next of ['fuzzy', 'any'] as const) {
        if (next === 'any' && !q.q!.trim().includes(' ')) break;
        const ids = await rankedIds(db, q, categoryIds, next, FUSION_CAP);
        if (ids.length) {
          keyword = ids;
          mode = next;
          break;
        }
      }
    }
    // Visual side: only candidates that pass the category and every filter (no text condition).
    const candidates = visual.map((v) => v.productId);
    const allowed = new Set(await rankedIds(db, { ...q, q: undefined }, categoryIds, 'exact', FUSION_CAP, candidates));
    const visualIds = candidates.filter((id) => allowed.has(id));
    const kw = new Set(keyword);
    let ids = fuseRanks(keyword, visualIds, visualWeightFor(mode, keyword.length));
    if (reorder) {
      // Option 2C: re-order the top by what the words ask for (kind of garment, colour, pattern).
      const facts = await rerankFacts(db, ids.slice(0, RERANK_TOP));
      ids = rerank(ids, facts, vt!.understood!, TEXT_WEIGHTS, rankBase(RERANK_TOP)).ids; // fixed scale: same strength for short and long lists
    }
    let colourFilter: HybridResult['colourFilter'] = null;
    if (filterColour) {
      const has = await withColours(db, ids, wantColours);
      const kept = ids.filter((id) => has.has(id));
      colourFilter = { colours: wantColours, relaxed: kept.length === 0 };
      if (kept.length) ids = kept;
    }
    const shown = new Set(ids);
    return {
      ids,
      mode,
      visualOnly: visualIds.filter((id) => !kw.has(id) && shown.has(id)).length,
      visualIds: candidates,
      colourFilter,
    };
  });

  const start = (q.page - 1) * q.pageSize;
  let items = await cardsByIds(db, fused.ids.slice(start, start + q.pageSize));
  if (fused.colourFilter && !fused.colourFilter.relaxed) {
    // Show each product's photo in the asked-for colour (e.g. its red variant), when it has one.
    const pics = await colourImages(db, items.map((i) => i.id), fused.colourFilter.colours);
    items = items.map((i) => {
      const pic = pics.get(i.id);
      return pic ? { ...i, image: { url: pic.url, alt: pic.alt } } : i;
    });
  }
  return { items, total: fused.ids.length, mode: fused.mode, visualMatches: fused.visualOnly, visualIds: fused.visualIds, colourFilter: fused.colourFilter };
}
