/**
 * Verified-purchase reviews. A customer can review a product once, only after an
 * order item for it has been delivered. Reviews containing links or blocked words are
 * held for moderation (admin queue arrives in Phase 4); everything else is published.
 * The product's average rating is recomputed in the same transaction.
 */
import { Router } from 'express';
import { z } from 'zod';
import { reviewSchema, type ReviewListResponse } from '@threadkart/shared';
import { pool, type Queryable } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { AppError, errors } from '../../lib/errors.js';
import { authenticate, requireAuth, requireRole } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { notifyAdmins } from '../seller/context.js';

const BLOCKED = /\b(fuck|shit|bitch|bastard|chutiya|madarchod|behenchod)\b/i;
const LINK = /(https?:\/\/|www\.|\.com\b|\.in\b)/i;
export const needsModeration = (text: string) => BLOCKED.test(text) || LINK.test(text);

export async function recomputeRating(db: Queryable, productId: string) {
  await db.query(
    `UPDATE products SET
       avg_rating = coalesce((SELECT round(avg(rating)::numeric, 2) FROM reviews WHERE product_id = $1 AND status = 'APPROVED'), 0),
       review_count = (SELECT count(*) FROM reviews WHERE product_id = $1 AND status = 'APPROVED')
     WHERE id = $1`,
    [productId],
  );
}

/** First name + last initial: enough to feel human, not enough to identify. */
const displayName = (full: string) => {
  const [first, ...rest] = full.trim().split(/\s+/);
  const last = rest.at(-1);
  return last ? `${first} ${last[0]!.toUpperCase()}.` : first!;
};

async function eligibleItem(userId: string, productId: string): Promise<string | null> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT oi.id FROM order_items oi
       JOIN seller_orders so ON so.id = oi.seller_order_id JOIN orders o ON o.id = so.order_id
      WHERE o.user_id = $1 AND oi.product_id = $2 AND NOT oi.is_swatch
        AND EXISTS (SELECT 1 FROM order_status_history h WHERE h.seller_order_id = so.id AND h.to_status = 'DELIVERED')
        AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.user_id = $1 AND r.product_id = $2)
      ORDER BY o.placed_at DESC LIMIT 1`,
    [userId, productId],
  );
  return rows[0]?.id ?? null;
}

export function reviewsRouter(): Router {
  const r = Router();
  const uuid = z.uuid();

  r.get('/products/:id/reviews', async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) throw errors.notFound('Product not found');
    const sort = ({ newest: 'r.created_at DESC', highest: 'r.rating DESC, r.created_at DESC', lowest: 'r.rating ASC, r.created_at DESC' } as const)[
      (req.query.sort as 'newest' | 'highest' | 'lowest') ?? 'newest'
    ] ?? 'r.created_at DESC';
    const page = Math.max(1, Math.min(100, Number(req.query.page) || 1));
    const [list, stats] = await Promise.all([
      pool.query(
        `SELECT r.id, r.rating, r.title, r.body, r.created_at, u.full_name, count(*) OVER()::int AS total
           FROM reviews r JOIN users u ON u.id = r.user_id
          WHERE r.product_id = $1 AND r.status = 'APPROVED' ORDER BY ${sort} LIMIT 10 OFFSET $2`,
        [id.data, (page - 1) * 10],
      ),
      pool.query<{ rating: number; n: number }>(
        `SELECT rating, count(*)::int AS n FROM reviews WHERE product_id = $1 AND status = 'APPROVED' GROUP BY rating`,
        [id.data],
      ),
    ]);
    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } as ReviewListResponse['distribution'];
    let sum = 0;
    let count = 0;
    for (const s of stats.rows) {
      distribution[s.rating as 1 | 2 | 3 | 4 | 5] = s.n;
      sum += s.rating * s.n;
      count += s.n;
    }
    const body: ReviewListResponse = {
      items: list.rows.map((x) => ({ id: x.id, rating: x.rating, title: x.title, body: x.body, authorName: displayName(x.full_name), createdAt: new Date(x.created_at).toISOString(), verifiedPurchase: true })),
      total: count,
      average: count ? Math.round((sum / count) * 10) / 10 : 0,
      distribution,
      page,
      pageCount: Math.max(1, Math.ceil(count / 10)),
    };
    res.json(body);
  });

  r.get('/products/:id/reviews/eligibility', authenticate, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) throw errors.notFound('Product not found');
    const auth = requireAuth(req);
    res.json({ canReview: auth.role === 'CUSTOMER' && (await eligibleItem(auth.userId, id.data)) !== null });
  });

  r.post('/products/:id/reviews', authenticate, requireRole('CUSTOMER'), validateBody(reviewSchema), async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) throw errors.notFound('Product not found');
    const { userId } = requireAuth(req);
    const itemId = await eligibleItem(userId, id.data);
    if (!itemId) throw new AppError(403, 'NOT_ELIGIBLE', 'You can review a product after it has been delivered to you, once per product.');
    const text = `${req.body.title ?? ''} ${req.body.body ?? ''}`;
    const status = needsModeration(text) ? 'PENDING' : 'APPROVED';
    await withTransaction(async (db) => {
      await db.query(
        `INSERT INTO reviews (product_id, user_id, order_item_id, rating, title, body, status) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [id.data, userId, itemId, req.body.rating, req.body.title ?? null, req.body.body ?? null, status],
      );
      await recomputeRating(db, id.data);
      if (status === 'PENDING') await notifyAdmins(db, { type: 'REVIEW_HELD', title: 'A review is waiting for moderation', link: '/admin/catalogue?tab=reviews' });
    });
    res.status(201).json({ status, message: status === 'APPROVED' ? 'Thanks! Your review is live.' : 'Thanks! Your review will appear after a quick check.' });
  });

  return r;
}
