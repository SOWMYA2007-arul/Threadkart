/**
 * Product matching on the product page ("Pairs well with", "More like this") and the admin labelling queue.
 * Scores and reasons come from the AI service; cards are hydrated here so only live, approved listings
 * with current prices are ever shown.
 */
import { Router } from 'express';
import { z } from 'zod';
import { matchLabelSchema, type MatchItem, type ProductMatches } from '@threadkart/shared';
import { pool } from '../../db/pool.js';
import { aiRequest } from '../../lib/aiClient.js';
import { writeAudit } from '../../lib/audit.js';
import { AppError, errors } from '../../lib/errors.js';
import { authenticate, requireRole } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { cardsByIds } from '../catalogue/catalogue.repo.js';

interface AiMatch {
  productId: string;
  score: number;
  role: string | null;
  colour: string | null;
  reasons: { code: string; text: string }[];
}

const uuid = z.uuid();
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/).optional();

async function hydrate(list: AiMatch[]): Promise<(MatchItem & { score: number })[]> {
  const cards = await cardsByIds(pool, list.map((m) => m.productId));
  const byId = new Map(cards.map((c) => [c.id, c]));
  // Suggest only what can be bought now.
  return list.filter((m) => (byId.get(m.productId)?.available ?? 0) > 0).map((m) => ({ product: byId.get(m.productId)!, reasons: m.reasons, role: m.role, colour: m.colour, score: m.score }));
}

async function fetchMatches(productId: string, colourHex: string | undefined, k = 8) {
  const body = { productId, k, ...(colourHex ? { colourHex } : {}) };
  const opts = { timeoutMs: 5000, unavailableMessage: 'Matching is unavailable right now.' };
  const [sim, comp] = await Promise.all([
    aiRequest<{ results: AiMatch[] }>('/v1/matching/similar', { ...opts, json: body }),
    aiRequest<{ results: AiMatch[]; anchorColour: string | null }>('/v1/matching/complements', { ...opts, json: body }),
  ]);
  return { similar: await hydrate(sim.results), complements: await hydrate(comp.results), anchorColour: comp.anchorColour };
}

export function matchingRouter(): Router {
  const r = Router();

  /** Never fails the product page: if the AI service is down the sections are simply hidden. */
  r.get('/products/:id/matches', async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) throw errors.notFound('Product not found');
    const colour = hex.safeParse(req.query.colour);
    let body: ProductMatches = { available: false, similar: [], complements: [], anchorColour: null };
    try {
      const m = await fetchMatches(id.data, colour.success ? colour.data : undefined);
      body = { available: true, similar: m.similar.map(({ score: _s, ...x }) => x), complements: m.complements.map(({ score: _s, ...x }) => x), anchorColour: m.anchorColour };
    } catch {
      /* 404 for a hidden product or AI unavailable: no matches */
    }
    res.set('Cache-Control', 'private, max-age=60').json(body);
  });

  // ------------------------------------------------------------- admin: label matches to measure quality
  const adminOnly = [authenticate, requireRole('ADMIN')];

  /** Next anchor with matcher suggestions not yet labelled (random live product that has a use). */
  r.get('/admin/matching/queue', ...adminOnly, async (req, res) => {
    const task = req.query.task === 'similar' ? 'similar' : 'complements';
    for (let attempt = 0; attempt < 6; attempt++) {
      const { rows } = await pool.query<{ id: string }>(
        `SELECT p.id FROM products p JOIN sellers s ON s.id = p.seller_id
          WHERE p.status = 'ACTIVE' AND s.status = 'APPROVED' AND cardinality(p.usage_tags) > 0 ORDER BY random() LIMIT 1`,
      );
      if (!rows[0]) break;
      const m = await fetchMatches(rows[0].id, undefined, 6);
      const list = task === 'similar' ? m.similar : m.complements;
      const { rows: done } = await pool.query<{ candidate_product_id: string }>(
        `SELECT candidate_product_id FROM match_labels WHERE source_product_id = $1`,
        [rows[0].id],
      );
      const labelled = new Set(done.map((d) => d.candidate_product_id));
      const todo = list.filter((x) => !labelled.has(x.product.id));
      if (!todo.length) continue;
      const [anchor] = await cardsByIds(pool, [rows[0].id]);
      return res.json({ task, anchor, anchorColour: m.anchorColour, candidates: todo });
    }
    res.json({ task, anchor: null, candidates: [] });
  });

  r.post('/admin/matching/labels', ...adminOnly, validateBody(matchLabelSchema), async (req, res) => {
    const b = req.body as z.infer<typeof matchLabelSchema>;
    if (b.sourceProductId === b.candidateProductId) throw new AppError(400, 'VALIDATION_ERROR', 'A product cannot be matched with itself');
    await pool.query(
      `INSERT INTO match_labels (source_product_id, candidate_product_id, label, match_role, labelled_by, notes)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (source_product_id, candidate_product_id) DO UPDATE SET label = EXCLUDED.label, match_role = EXCLUDED.match_role, labelled_by = EXCLUDED.labelled_by, notes = EXCLUDED.notes, created_at = now()`,
      [b.sourceProductId, b.candidateProductId, b.label, b.role ?? null, req.auth!.userId, b.notes ?? null],
    );
    await writeAudit(pool, { actorUserId: req.auth!.userId, actorRole: 'ADMIN', action: 'MATCH_LABEL', entityType: 'product', entityId: b.sourceProductId, after: { candidate: b.candidateProductId, label: b.label }, ip: req.ip ?? null });
    res.status(204).end();
  });

  r.get('/admin/matching/stats', ...adminOnly, async (_req, res) => {
    const { rows } = await pool.query<{ role: string | null; good: number; total: number }>(
      `SELECT CASE WHEN match_role IS NULL THEN 'similar' ELSE 'complements' END AS role,
              count(*) FILTER (WHERE label = 'GOOD')::int AS good, count(*)::int AS total
         FROM match_labels GROUP BY 1`,
    );
    res.json({ items: rows.map((r) => ({ task: r.role, good: r.good, total: r.total, precision: r.total ? r.good / r.total : null })) });
  });

  return r;
}
