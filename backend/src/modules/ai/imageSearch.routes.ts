/**
 * Photo search: the browser uploads a picture of a fabric, we return visually similar fabrics in stock.
 *
 *   browser ──multipart──▶ Node (validate, strip metadata, rate-limit) ──▶ AI service (embed + vector search)
 *          ◀── product cards (live prices, ACTIVE listings only) ◀── Node hydrates ids from SQL ◀──
 *
 * The photo is held in memory for the request only. It is never stored or logged; the analytics event
 * records only the detected colour families and the result count.
 */
import { Router } from 'express';
import { z } from 'zod';
import { productQuerySchema, type DetectedColour, type ImageSearchResponse, type ImageSearchResult, type ImageSearchText } from '@threadkart/shared';
import { pool } from '../../db/pool.js';
import { actorHash } from '../../lib/actor.js';
import { aiRequest } from '../../lib/aiClient.js';
import { createLimiter } from '../../middleware/rateLimit.js';
import { checkUpload, singleFile } from '../../middleware/upload.js';
import { env } from '../../config/env.js';
import { cardsByIds, categoryContext, listProducts } from '../catalogue/catalogue.repo.js';
import { colourImages, PHOTO_WEIGHTS, rerank, rerankFacts, RERANK_TOP, scoreBase } from '../catalogue/rerank.js';
import { logImageSearch } from '../catalogue/events.service.js';

interface AiSearchResponse {
  model: string;
  degraded: boolean;
  lowConfidence: boolean;
  results: { productId: string; imageId: string; score: number }[];
  queryColours: DetectedColour[];
  tookMs: number;
  /** Option 2B: what the shopper's words asked for (null when no text was sent). */
  text?: { applied: boolean; weight: number; colours: string[]; patterns: string[]; excludeColours: string[]; excludePatterns: string[]; garments?: string[]; fabric?: boolean } | null;
}

const filtersSchema = z.object({
  category: z.string().regex(/^[a-z0-9-]{1,100}$/).optional(),
  maxPrice: z.coerce.number().positive().max(1_000_000).optional(),
  inStock: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  /** Option 2B: words that change what the photo finds ("in blue", "with stripes"). */
  text: z.string().trim().max(200, 'Keep the description under 200 characters').optional().transform((v) => v || undefined),
});

export function imageSearchRouter(): Router {
  const r = Router();
  // Embedding is CPU-heavy: 12 searches per minute per IP is plenty for a person and blunts scraping.
  const limiter = createLimiter({ windowMs: 60_000, limit: 12, keyPrefix: 'image-search' });

  r.post('/ai/image-search', limiter, singleFile, async (req, res) => {
    const filters = filtersSchema.parse(req.body ?? {});
    const file = checkUpload(req.file, ['image/jpeg', 'image/png', 'image/webp'], { minSide: 64 });

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(file.buffer)], { type: file.type }), 'query');
    if (filters.text) form.append('text', filters.text);
    const ai = await aiRequest<AiSearchResponse>('/v1/image-search', { method: 'POST', body: form });

    const cards = await cardsByIds(pool, ai.results.map((x) => x.productId));
    const subtree = filters.category ? await categorySlugs(filters.category) : null;
    const hits = new Map(ai.results.map((x) => [x.productId, x]));
    const images = await matchedImageUrls(ai.results.map((x) => x.imageId));

    let matching = cards.filter((c) => (!subtree || subtree.has(c.category.slug)) && (!filters.maxPrice || c.priceMin <= filters.maxPrice) && (!filters.inStock || c.available > 0));
    // Option 2B: a colour the shopper typed is a requirement ("in blue" never shows a red dress). If nothing in
    // the matches has that colour, show the closest looks anyway and say so (colourRelaxed), rather than an empty page.
    let text: ImageSearchText | null = null;
    if (ai.text) {
      const families = await colourFamilies(matching.map((c) => c.id));
      const excluded = new Set(ai.text.excludeColours);
      const excludedPatterns = new Set(ai.text.excludePatterns);
      matching = matching.filter((c) => {
        const fams = families.get(c.id) ?? [];
        // "not black": drop products that only come in black. "without checks": drop products labelled checks
        // (CLIP can't follow "without", so this is the only way the words can take effect).
        return !(fams.length && fams.every((f) => excluded.has(f))) && !excludedPatterns.has(c.pattern);
      });
      const wanted = new Set(ai.text.colours);
      const withColour = wanted.size ? matching.filter((c) => (families.get(c.id) ?? []).some((f) => wanted.has(f))) : matching;
      const colourRelaxed = wanted.size > 0 && withColour.length === 0 && matching.length > 0;
      if (!colourRelaxed) matching = withColour;
      const { applied, colours, patterns, excludeColours, excludePatterns } = ai.text;
      text = { applied, colours, patterns, excludeColours, excludePatterns, colourRelaxed };
    }

    // Option 2C: re-order the top by colour (the words' colour, else the photo's palette), pattern and kind of garment
    // named in the words. The photo stays dominant (PHOTO_WEIGHTS); each result gets up to two short reasons.
    let reasons = new Map<string, string[]>();
    if (env.searchRerank && matching.length > 1) {
      const top = matching.slice(0, RERANK_TOP);
      const want = {
        colours: text && !text.colourRelaxed ? text.colours : [],
        patterns: text?.patterns ?? [],
        garments: ai.text?.garments ?? [],
        fabric: ai.text?.fabric ?? false,
      };
      const facts = await rerankFacts(pool, top.map((c) => c.id));
      const r = rerank(top.map((c) => c.id), facts, want, PHOTO_WEIGHTS, scoreBase(top.map((c) => hits.get(c.id)!.score)), ai.queryColours);
      const byId = new Map(matching.map((c) => [c.id, c]));
      matching = r.ids.map((id) => byId.get(id)!).concat(matching.slice(RERANK_TOP));
      reasons = r.reasons;
    }

    // Option 2D: with a typed colour, show the product's photo in that colour when the best-matching photo is another one.
    const shown = matching.slice(0, 48);
    const pics = text && text.colours.length && !text.colourRelaxed ? await colourImages(pool, shown.map((c) => c.id), text.colours) : new Map<string, { url: string; imageIds: Set<string> }>();
    let results: ImageSearchResult[] = shown.map((product) => {
      const h = hits.get(product.id)!;
      const pic = pics.get(product.id);
      const matchedImage = pic && !pic.imageIds.has(h.imageId) ? pic.url : images.get(h.imageId) ?? product.image?.url ?? null;
      return { product, score: h.score, matchedImage, reasons: reasons.get(product.id) ?? [] };
    });

    // Photo matching not ready yet (index still building, or nothing indexed): never show an empty page.
    // Fall back to products in the photo's main colours, clearly labelled as such.
    const index = await indexProgress();
    let fallback: ImageSearchResponse['fallback'] = null;
    if (results.length === 0 && ai.results.length === 0) {
      const families = [...new Set(ai.queryColours.map((c) => c.family))].slice(0, 2);
      const q = productQuerySchema.parse({
        ...(families.length ? { colour: families.join(',') } : {}),
        ...(filters.inStock ? { inStock: 'true' } : {}),
        ...(filters.maxPrice ? { priceMax: String(filters.maxPrice) } : {}),
        sort: 'popular', pageSize: '24',
      });
      const ids = subtree ? (await categoryContext(pool, filters.category!))?.subtreeIds ?? null : null;
      const found = await listProducts(pool, q, ids);
      results = found.items.map((product) => ({ product, score: 0, matchedImage: product.image?.url ?? null }));
      fallback = { reason: index.indexed < index.total ? 'INDEXING' : 'NO_MATCH', colours: families };
    }

    const searchEventId = await logImageSearch(
      actorHash(req, res),
      {
        colours: ai.queryColours.map((c) => c.family),
        model: ai.model,
        ...(filters.category ? { category: filters.category } : {}),
        ...(filters.inStock ? { inStock: true } : {}),
        // Only what the words were understood as, never the raw text (like the photo, it isn't stored).
        ...(text ? { text: { colours: text.colours, patterns: text.patterns, applied: text.applied } } : {}),
      },
      results.length,
    );
    const body: ImageSearchResponse = { results, fallback, index, queryColours: ai.queryColours.map(({ hex, share, family }) => ({ hex, share, family })), model: ai.model, degraded: ai.degraded, lowConfidence: ai.lowConfidence, tookMs: ai.tookMs, searchEventId, text };
    res.set('Cache-Control', 'no-store').json(body);
  });

  /** How many catalogue photos photo search can match against, vs how many there are. */
  async function indexProgress(): Promise<{ indexed: number; total: number }> {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM product_images pi JOIN products p ON p.id = pi.product_id WHERE p.status = 'ACTIVE'`,
    );
    let indexed = 0;
    try {
      indexed = (await aiRequest<{ indexedImages: number }>('/v1/image-search/status', { timeoutMs: 3000 })).indexedImages;
    } catch {
      /* AI service unreachable: the search itself would have failed first */
    }
    return { indexed: Math.min(indexed, rows[0]!.n), total: rows[0]!.n };
  }

  /** Lets the UI say "basic matching" when CLIP is down, without exposing internals. */
  r.get('/ai/image-search/status', async (_req, res) => {
    try {
      const s = await aiRequest<{ model: string; degraded: boolean; indexedImages: number }>('/v1/image-search/status');
      res.json({ available: true, model: s.model, degraded: s.degraded, indexedImages: s.indexedImages });
    } catch {
      res.json({ available: false });
    }
  });

  return r;
}

async function categorySlugs(slug: string): Promise<Set<string>> {
  const ctx = await categoryContext(pool, slug);
  if (!ctx) return new Set();
  const { rows } = await pool.query<{ slug: string }>('SELECT slug FROM categories WHERE id = ANY($1::int[])', [ctx.subtreeIds]);
  return new Set(rows.map((r) => r.slug));
}

/** Active variant colour families per product (Option 2B colour requirement). */
async function colourFamilies(productIds: string[]): Promise<Map<string, string[]>> {
  if (!productIds.length) return new Map();
  const { rows } = await pool.query<{ product_id: string; families: string[] }>(
    `SELECT product_id, array_agg(DISTINCT colour_family) AS families FROM product_variants
      WHERE product_id = ANY($1::uuid[]) AND is_active AND colour_family IS NOT NULL GROUP BY product_id`,
    [productIds],
  );
  return new Map(rows.map((r) => [r.product_id, r.families]));
}

async function matchedImageUrls(imageIds: string[]): Promise<Map<string, string>> {
  const ids = imageIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (!ids.length) return new Map();
  const { rows } = await pool.query<{ id: string; url: string }>('SELECT id, url FROM product_images WHERE id = ANY($1::uuid[])', [ids]);
  return new Map(rows.map((r) => [r.id, r.url]));
}
