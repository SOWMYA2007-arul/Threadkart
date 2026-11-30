/**
 * Fabric assistant (RAG over the live catalogue + a fabric guide knowledge base).
 *
 *   1. AI service /understand  -> intent + structured filters (+ semantic candidates when enabled)
 *   2. Node retrieval          -> keyword/filter search (same engine as /search) fused with semantic ranks (RRF);
 *                                 if nothing matches, filters are loosened one at a time and we say which
 *   3. AI service /answer      -> short reply grounded in DB facts (+ guides), checked for invented prices/citations
 *   4. Response                -> reply text + product cards rendered from the database (never from model text)
 *
 * Privacy: the message is used for this request only. Analytics keep the understood filters and result count,
 * never the text. Personal data (emails, phone numbers, long numbers) is redacted before the LLM call.
 */
import { Router } from 'express';
import {
  assistantChatSchema,
  assistantFiltersSchema,
  productQuerySchema,
  type AssistantFilters,
  type AssistantIntent,
  type AssistantReply,
  type ProductCard,
  type ProductQuery,
} from '@threadkart/shared';
import { pool } from '../../db/pool.js';
import { actorHash } from '../../lib/actor.js';
import { aiRequest } from '../../lib/aiClient.js';
import { verifyAccessToken } from '../../lib/jwt.js';
import { answerSupport, detectSupport } from './support.js';
import { createLimiter } from '../../middleware/rateLimit.js';
import { validateBody } from '../../middleware/validate.js';
import { listProducts, searchProgressive } from '../catalogue/catalogue.repo.js';
import { logStructuredSearch } from '../catalogue/events.service.js';

const UNAVAILABLE = 'The fabric assistant is taking a break. You can still search and filter fabrics as usual.';
const RESULT_LIMIT = 8;

interface Understood {
  understanding: { intent: AssistantIntent; filters: AssistantFilters };
  extractor: 'rules' | 'llm';
  semantic: { productId: string; score: number }[];
}
interface Answered {
  text: string;
  recommended: string[];
  followUps: string[];
  mode: 'ai' | 'basic';
  notice?: AssistantReply['notice'];
  sources: { ref: string; title: string; excerpt?: string }[];
}

/** Filters → catalogue query (same parameters as the /search page). */
export function toQuery(f: AssistantFilters, pageSize = 24): ProductQuery {
  return productQuerySchema.parse({
    q: f.keywords.join(' ') || undefined,
    material: f.materials.join(',') || undefined,
    pattern: f.patterns.join(',') || undefined,
    colour: f.colours.join(',') || undefined,
    usage: f.usage.join(',') || undefined,
    occasion: f.occasions.join(',') || undefined,
    priceMin: f.priceMin ?? undefined,
    priceMax: f.priceMax ?? undefined,
    gsmMin: f.gsmMin ?? undefined,
    gsmMax: f.gsmMax ?? undefined,
    moqMax: f.quantity ?? undefined,
    channel: f.wholesale ? 'wholesale' : undefined,
    inStock: 'true',
    sort: f.sort ?? undefined,
    pageSize,
  });
}

export function searchUrl(f: AssistantFilters): string {
  const q = toQuery(f);
  const p = new URLSearchParams();
  const set = (k: string, v: unknown) => v !== undefined && v !== null && v !== '' && p.set(k, Array.isArray(v) ? v.join(',') : String(v));
  set('q', q.q);
  set('material', q.material);
  set('pattern', q.pattern);
  set('colour', q.colour);
  set('usage', q.usage);
  set('occasion', q.occasion);
  set('priceMin', q.priceMin);
  set('priceMax', q.priceMax);
  set('gsmMin', q.gsmMin);
  set('gsmMax', q.gsmMax);
  set('moqMax', q.moqMax);
  set('channel', q.channel);
  set('sort', q.sort);
  set('inStock', 'true');
  return `/search?${p}`;
}

/**
 * Loosen filters one at a time (least important first) until something matches.
 * Fibre and use are kept longest: they define what the shopper is making.
 */
const RELAX_STEPS: { label: string; apply: (f: AssistantFilters) => AssistantFilters | null }[] = [
  { label: 'the fabric name', apply: (f) => (f.keywords.length ? { ...f, keywords: [] } : null) },
  { label: 'the occasion', apply: (f) => (f.occasions.length ? { ...f, occasions: [] } : null) },
  { label: 'the colour', apply: (f) => (f.colours.length ? { ...f, colours: [] } : null) },
  { label: 'the pattern', apply: (f) => (f.patterns.length ? { ...f, patterns: [] } : null) },
  { label: 'the fabric weight', apply: (f) => (f.gsmMin !== null || f.gsmMax !== null ? { ...f, gsmMin: null, gsmMax: null } : null) },
  { label: 'the budget (by 30%)', apply: (f) => (f.priceMax !== null ? { ...f, priceMax: Math.round(f.priceMax * 1.3), priceMin: null } : null) },
  { label: 'the minimum order', apply: (f) => (f.quantity !== null || f.wholesale ? { ...f, quantity: null, wholesale: false } : null) },
  { label: 'the garment type', apply: (f) => (f.usage.length ? { ...f, usage: [] } : null) },
];

/** Reciprocal rank fusion of keyword/filter ranks and semantic ranks (k = 60, the usual constant). */
export function fuse(keyword: ProductCard[], semantic: ProductCard[], k = 60): ProductCard[] {
  const score = new Map<string, number>();
  const card = new Map<string, ProductCard>();
  for (const [list, weight] of [[keyword, 1], [semantic, 1]] as const) {
    list.forEach((c, i) => {
      score.set(c.id, (score.get(c.id) ?? 0) + weight / (k + i + 1));
      card.set(c.id, c);
    });
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => card.get(id)!);
}

async function retrieve(filters: AssistantFilters, semantic: Understood['semantic']) {
  let f = filters;
  const relaxed: string[] = [];
  for (let step = -1; step < RELAX_STEPS.length; step++) {
    if (step >= 0) {
      const next = RELAX_STEPS[step]!.apply(f);
      if (!next) continue;
      f = next;
      relaxed.push(RELAX_STEPS[step]!.label);
    }
    const q = toQuery(f);
    const kw = await searchProgressive(pool, q, null);
    if (kw.total === 0) continue;
    let items = kw.items;
    // Semantic candidates only count if they also pass the filters; an explicit sort order wins over relevance.
    if (semantic.length && !f.sort) {
      const sem = await listProducts(pool, { ...q, q: undefined, pageSize: 48 }, null, 'exact', semantic.map((s) => s.productId));
      const rank = new Map(semantic.map((s, i) => [s.productId, i]));
      items = fuse(kw.items, [...sem.items].sort((a, b) => rank.get(a.id)! - rank.get(b.id)!));
    }
    return { items: items.slice(0, RESULT_LIMIT), total: Math.max(kw.total, items.length), filters: f, relaxed };
  }
  return { items: [] as ProductCard[], total: 0, filters, relaxed: [] as string[] };
}

/** Extra facts for the LLM that cards don't carry (description, uses, widths, swatches). */
async function factsFor(cards: ProductCard[]) {
  if (!cards.length) return [];
  const { rows } = await pool.query<{ id: string; description: string; usage_tags: string[]; width: string | null; swatch: boolean }>(
    `SELECT p.id, p.description, p.usage_tags,
            (SELECT max(width_inches)::text FROM product_variants v WHERE v.product_id = p.id AND v.is_active) AS width,
            EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active AND v.swatch_price IS NOT NULL) AS swatch
       FROM products p WHERE p.id = ANY($1::uuid[])`,
    [cards.map((c) => c.id)],
  );
  const extra = new Map(rows.map((r) => [r.id, r]));
  return cards.map((c, i) => {
    const x = extra.get(c.id);
    return {
      ref: `P${i + 1}`,
      name: c.name,
      material: c.material,
      pattern: c.pattern,
      colours: c.colours.map((s) => s.name).filter((n): n is string => Boolean(n)).slice(0, 8),
      gsm: c.gsm,
      widthInches: x?.width ? Number(x.width) : null,
      priceFrom: c.priceMin,
      priceUnit: c.priceUnit,
      inStock: c.available > 0,
      wholesale: c.wholesale,
      swatch: Boolean(x?.swatch),
      rating: c.reviewCount ? c.rating : null,
      bestFor: (x?.usage_tags ?? []).slice(0, 8),
      seller: c.seller.name,
      description: (x?.description ?? '').replace(/\s+/g, ' ').slice(0, 300),
    };
  });
}

export function assistantRouter(): Router {
  const r = Router();
  // Each message can cost two LLM calls on a shared free-tier quota: 20 per 10 minutes per user (or IP).
  const limiter = createLimiter({ windowMs: 10 * 60_000, limit: 20, keyPrefix: 'assistant', key: 'user' });

  r.post('/assistant/chat', limiter, validateBody(assistantChatSchema), async (req, res) => {
    const body = req.body as ReturnType<typeof assistantChatSchema.parse>;

    // Orders, delivery, returns, coupons, site help: answered from the database, never by the LLM
    // (exact dates and amounts; a customer's orders are personal data). Works even if the AI service is down.
    const topic = detectSupport(body.message);
    if (topic) {
      const viewer = optionalViewer(req);
      const s = await answerSupport(topic, body.message, viewer?.role === 'CUSTOMER' ? viewer.userId : null);
      const reply: AssistantReply = {
        intent: 'support', text: s.text, mode: 'basic', notice: null, refs: {}, products: [], sources: [],
        followUps: s.followUps.slice(0, 3), actions: s.actions.slice(0, 4), filters: body.previous ?? assistantFiltersSchema.parse({}), relaxed: [], total: 0, searchUrl: null, searchEventId: null,
      };
      return void res.set('Cache-Control', 'no-store').json(reply);
    }

    const opts = { unavailableMessage: UNAVAILABLE, timeoutMs: 20_000 };
    const u = await aiRequest<Understood>('/v1/assistant/understand', {
      ...opts,
      json: { message: body.message, history: body.history, previous: body.previous, previousPrices: body.previousPrices },
    });
    const { intent } = u.understanding;
    let filters = u.understanding.filters;

    let items: ProductCard[] = [];
    let total = 0;
    let relaxed: string[] = [];
    let searchEventId: number | null = null;
    if (intent === 'search') {
      const found = await retrieve(filters, u.semantic);
      ({ items, total, relaxed } = found);
      filters = found.filters;
      searchEventId = await logStructuredSearch('ASSISTANT', actorHash(req, res), { ...filters, extractor: u.extractor, relaxed }, total);
    }

    const facts = await factsFor(items);
    const a = await aiRequest<Answered>('/v1/assistant/answer', {
      ...opts,
      json: { message: body.message, history: body.history, understanding: { intent, filters }, products: facts, relaxed, total },
    });

    // Recommended products first, then the other matches; refs map P# to ids for the client.
    const refs = Object.fromEntries(facts.map((f, i) => [f.ref, items[i]!.id]));
    const order = [...a.recommended.map((ref) => refs[ref]).filter(Boolean), ...items.map((c) => c.id)];
    const byId = new Map(items.map((c) => [c.id, c]));
    const products = [...new Set(order)].map((id) => byId.get(id as string)!).filter(Boolean);

    const reply: AssistantReply = {
      intent,
      text: a.text,
      mode: a.mode,
      notice: a.notice ?? null,
      refs,
      products,
      sources: a.sources.map((s) => ({ ref: s.ref, title: s.title, excerpt: s.excerpt ?? '' })),
      followUps: a.followUps.slice(0, 3),
      actions: [],
      filters,
      relaxed,
      total,
      searchUrl: intent === 'search' && total > 0 ? searchUrl(filters) : null,
      searchEventId,
    };
    res.set('Cache-Control', 'no-store').json(reply);
  });

  r.get('/assistant/status', async (_req, res) => {
    try {
      const s = await aiRequest<{ llm: { enabled: boolean }; semantic: { enabled: boolean } }>('/v1/assistant/status', { timeoutMs: 3000 });
      res.json({ available: true, mode: s.llm.enabled ? 'ai' : 'basic', semantic: s.semantic.enabled });
    } catch {
      res.json({ available: false });
    }
  });

  return r;
}

/** The signed-in user if a valid access token was sent; anonymous otherwise (the chat is public). */
function optionalViewer(req: { get(h: string): string | undefined }) {
  const header = req.get('authorization');
  if (!header?.startsWith('Bearer ')) return null;
  try {
    return verifyAccessToken(header.slice(7).trim());
  } catch {
    return null;
  }
}
