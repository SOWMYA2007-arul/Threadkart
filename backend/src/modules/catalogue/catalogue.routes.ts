import { Router } from 'express';
import { z } from 'zod';
import { productEventSchema, productQuerySchema, type CategoryNode, type ProductListResponse } from '@threadkart/shared';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { actorHash } from '../../lib/actor.js';
import { errors } from '../../lib/errors.js';
import { TtlCache } from '../../lib/ttlCache.js';
import { createLimiter } from '../../middleware/rateLimit.js';
import { validateBody } from '../../middleware/validate.js';
import { categoryContext, categoryTree, facets, productDetail } from './catalogue.repo.js';
import { activeCollections, discover } from './discover.service.js';
import { logProductEvent, logSearch } from './events.service.js';
import { hybridSearch } from './hybrid-search.js';

const treeCache = new TtlCache<CategoryNode[]>(env.CATALOGUE_CACHE_SECONDS * 1000, 1);

const uuid = z.uuid({ error: 'Not found' });
const slugParam = z.string().regex(/^[a-z0-9-]{1,140}$/);

export function catalogueRouter(): Router {
  const r = Router();
  const eventLimiter = createLimiter({ windowMs: 60_000, limit: 120, keyPrefix: 'events' });

  r.get('/categories', async (_req, res) => {
    res.set('Cache-Control', 'public, max-age=60');
    // Product counts per category are cached briefly (CATALOGUE_CACHE_SECONDS); the tree itself rarely changes.
    res.json({ categories: await treeCache.get('tree', () => categoryTree(pool)) });
  });

  r.get('/products', async (req, res) => {
    const q = productQuerySchema.parse(req.query);
    const cat = q.category ? await categoryContext(pool, q.category) : null;
    if (q.category && !cat) throw errors.notFound('Category not found');
    const ids = cat?.subtreeIds ?? null;

    // Keyword search, fused with visual text-to-image matches when the AI service can provide them (Option 2A).
    const { mode, visualMatches, visualIds, colourFilter, ...result } = await hybridSearch(pool, q, ids);
    const facetData = await facets(pool, q, ids, mode, visualIds);

    // Log keyword searches once per query (page 1 only), including zero-result ones.
    let searchEventId: number | null = null;
    if (q.q && q.page === 1) {
      const { q: _q, page: _p, pageSize: _s, ...filters } = q;
      searchEventId = await logSearch({ actorHash: actorHash(req, res), rawQuery: q.q, filters: { ...filters, matchMode: mode, ...(visualMatches ? { visualMatches } : {}) }, resultCount: result.total });
    }

    const body: ProductListResponse = {
      items: result.items,
      total: result.total,
      page: q.page,
      pageSize: q.pageSize,
      pageCount: Math.max(1, Math.ceil(result.total / q.pageSize)),
      facets: facetData,
      matchMode: mode,
      visualMatches,
      colourFilter,
      searchEventId,
      category: cat ? { slug: cat.slug, name: cat.name, description: cat.description, breadcrumb: cat.breadcrumb } : null,
    };
    res.json(body);
  });

  /** Side-by-side data for up to 4 products. Unknown/hidden ids are omitted. */
  r.get('/products/compare', async (req, res) => {
    const raw = typeof req.query.ids === 'string' ? req.query.ids.split(',') : [];
    const ids = z.array(uuid).min(1, 'Choose products to compare').max(4, 'Compare up to 4 products').parse(raw.filter(Boolean));
    const details = await Promise.all([...new Set(ids)].map((id) => productDetail(pool, id)));
    res.json({ products: details.filter(Boolean) });
  });

  r.get('/products/:id', async (req, res) => {
    const parsed = uuid.safeParse(req.params.id);
    if (!parsed.success) throw errors.notFound('Product not found');
    const product = await productDetail(pool, parsed.data);
    if (!product) throw errors.notFound('Product not found');
    res.json({ product });
  });

  r.get('/discover', async (req, res) => {
    const exclude = typeof req.query.exclude === 'string' ? req.query.exclude.split(',').filter((s) => /^[a-z0-9-]{1,100}$/.test(s)).slice(0, 10) : [];
    res.json(await discover(exclude));
  });

  r.get('/collections/:slug', async (req, res) => {
    const slug = slugParam.safeParse(req.params.slug);
    if (!slug.success) throw errors.notFound('Collection not found');
    const [collection] = await activeCollections(48, slug.data);
    if (!collection) throw errors.notFound('This collection is not available right now');
    res.json({ collection });
  });

  r.post('/events/product', eventLimiter, validateBody(productEventSchema), async (req, res) => {
    const ok = await logProductEvent(actorHash(req, res), req.body);
    res.status(ok ? 202 : 404).json(ok ? { recorded: true } : { error: { code: 'NOT_FOUND', message: 'Product not found' } });
  });

  return r;
}
