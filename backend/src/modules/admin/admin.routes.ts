/**
 * Admin console API. Every state-changing action writes an audit_logs row (append-only,
 * DB-enforced) with the before/after state, actor, IP and user agent.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  categoryInputSchema,
  disputeUpdateSchema,
  productDecisionSchema,
  reviewDecisionSchema,
  sellerDecisionSchema,
  userActionSchema,
} from '@threadkart/shared';
import type pg from 'pg';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { pool, type Queryable } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { writeAudit } from '../../lib/audit.js';
import { AppError, errors } from '../../lib/errors.js';
import { actionEmail, sendMail } from '../../lib/mailer.js';
import { getStorage } from '../../lib/storage.js';
import type { DetectedType } from '../../lib/files.js';
import { authenticate, requireAuth, requireRole } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { revokeAllUserSessions } from '../auth/auth.repo.js';
import { sendPasswordReset } from '../auth/auth.service.js';
import { notify, notifySeller } from '../notifications/notify.js';
import { orderDetail } from '../orders/orders.service.js';
import { recomputeRating } from '../reviews/reviews.routes.js';
import { editableProduct } from '../seller/products.service.js';

const uuid = z.uuid();
const id = (raw: unknown, what = 'Not found') => {
  const r = uuid.safeParse(raw);
  if (!r.success) throw errors.notFound(what);
  return r.data;
};
const page = (req: Request) => Math.max(1, Math.min(1000, Number(req.query.page) || 1));
const str = (v: unknown, max = 80) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const enumParam = (v: unknown) => (typeof v === 'string' && /^[A-Z_]{3,20}$/.test(v) ? v : null);

function audit(db: Queryable, req: Request, action: string, entityType: string, entityId: string, before?: unknown, after?: unknown) {
  const a = requireAuth(req);
  return writeAudit(db, { actorUserId: a.userId, actorRole: 'ADMIN', action, entityType, entityId, before, after, ip: req.ip, userAgent: req.get('user-agent') });
}

const paged = <T extends { total_count?: number }>(rows: T[], p: number, size: number) => {
  const total = rows[0]?.total_count ?? 0;
  return { items: rows.map(({ total_count: _t, ...r }) => r), total, page: p, pageCount: Math.max(1, Math.ceil(total / size)) };
};

export function adminRouter(): Router {
  const r = Router();
  r.use(authenticate, requireRole('ADMIN'));

  // ---------------------------------------------------------------- overview
  r.get('/overview', async (_req, res) => {
    const [counts, money, daily] = await Promise.all([
      pool.query(`SELECT
          (SELECT count(*)::int FROM users WHERE role = 'CUSTOMER' AND status <> 'DELETED') AS customers,
          (SELECT count(*)::int FROM users WHERE role = 'SELLER' AND status <> 'DELETED') AS sellers,
          (SELECT count(*)::int FROM users WHERE role = 'ADMIN' AND status <> 'DELETED') AS admins,
          (SELECT count(*)::int FROM sellers WHERE status = 'PENDING') AS pending_sellers,
          (SELECT count(*)::int FROM products WHERE status = 'PENDING_REVIEW') AS pending_products,
          (SELECT count(*)::int FROM reviews WHERE status = 'PENDING') AS pending_reviews,
          (SELECT count(*)::int FROM disputes WHERE status IN ('OPEN','IN_REVIEW')) AS open_disputes,
          (SELECT count(*)::int FROM products WHERE status = 'ACTIVE') AS active_products`),
      pool.query(`SELECT coalesce(sum(grand_total), 0)::float8 AS gmv, count(*)::int AS orders,
                         count(*) FILTER (WHERE placed_at >= date_trunc('day', now()))::int AS today,
                         (SELECT coalesce(sum(amount), 0)::float8 FROM refunds WHERE created_at > now() - interval '30 days' AND status <> 'FAILED') AS refunds
                    FROM orders WHERE confirmed_at IS NOT NULL AND placed_at > now() - interval '30 days'`),
      pool.query(`SELECT d::date::text AS date, coalesce(sum(o.grand_total), 0)::float8 AS gmv, count(o.id)::int AS orders
                    FROM generate_series(date_trunc('day', now() - interval '29 days'), date_trunc('day', now()), interval '1 day') d
                    LEFT JOIN orders o ON o.confirmed_at IS NOT NULL AND date_trunc('day', o.placed_at) = d
                   GROUP BY d ORDER BY d`),
    ]);
    const c = counts.rows[0];
    res.json({
      users: { customers: c.customers, sellers: c.sellers, admins: c.admins },
      pendingSellerApprovals: c.pending_sellers,
      queues: { sellers: c.pending_sellers, products: c.pending_products, reviews: c.pending_reviews, disputes: c.open_disputes },
      activeProducts: c.active_products,
      last30Days: money.rows[0],
      daily: daily.rows,
    });
  });

  // ---------------------------------------------------------------- sellers
  r.get('/sellers', async (req, res) => {
    const p = page(req);
    const { rows } = await pool.query(
      `SELECT s.id, s.business_name AS "businessName", s.slug, s.seller_type AS "sellerType", s.status, s.gstin, s.display_location AS "displayLocation",
              s.created_at AS "createdAt", s.is_sample AS "isSample", u.email, u.email_verified_at IS NOT NULL AS "emailVerified",
              (SELECT count(*)::int FROM seller_verifications d WHERE d.seller_id = s.id) AS documents,
              (SELECT count(*)::int FROM products p WHERE p.seller_id = s.id AND p.status = 'ACTIVE') AS "activeProducts",
              count(*) OVER()::int AS total_count
         FROM sellers s JOIN users u ON u.id = s.user_id
        WHERE ($1::seller_status IS NULL OR s.status = $1::seller_status) AND ($2::text IS NULL OR s.business_name ILIKE '%' || $2 || '%' OR u.email ILIKE '%' || $2 || '%')
        ORDER BY CASE s.status WHEN 'PENDING' THEN 0 ELSE 1 END, s.created_at DESC LIMIT 25 OFFSET $3`,
      [enumParam(req.query.status), str(req.query.q), (p - 1) * 25],
    );
    res.json(paged(rows, p, 25));
  });

  r.get('/sellers/:id', async (req, res) => {
    const sellerId = id(req.params.id, 'Seller not found');
    const { rows } = await pool.query(
      `SELECT s.*, u.email, u.full_name, u.phone, u.email_verified_at,
              coalesce((SELECT json_agg(json_build_object('id', d.id, 'documentType', d.document_type, 'fileName', d.file_name, 'contentType', d.content_type, 'status', d.status, 'createdAt', d.created_at) ORDER BY d.created_at)
                         FROM seller_verifications d WHERE d.seller_id = s.id), '[]') AS documents,
              (SELECT json_object_agg(status, n) FROM (SELECT status, count(*)::int AS n FROM products WHERE seller_id = s.id GROUP BY status) x) AS product_counts
         FROM sellers s JOIN users u ON u.id = s.user_id WHERE s.id = $1`,
      [sellerId],
    );
    if (!rows[0]) throw errors.notFound('Seller not found');
    const s = rows[0];
    res.json({
      seller: {
        id: s.id, businessName: s.business_name, slug: s.slug, sellerType: s.seller_type, status: s.status, gstin: s.gstin, description: s.description,
        displayLocation: s.display_location, rejectionReason: s.rejection_reason, createdAt: s.created_at, approvedAt: s.approved_at, isSample: s.is_sample,
        owner: { name: s.full_name, email: s.email, phone: s.phone, emailVerified: Boolean(s.email_verified_at) },
        documents: s.documents, productCounts: s.product_counts ?? {},
      },
    });
  });

  /** Streams (local) or redirects to a 5-minute signed URL (Cloudinary). Never a public link. */
  r.get('/sellers/:id/documents/:docId', async (req, res) => {
    const { rows } = await pool.query<{ storage_key: string; content_type: DetectedType; file_name: string }>(
      `SELECT storage_key, content_type, file_name FROM seller_verifications WHERE id = $1 AND seller_id = $2`,
      [id(req.params.docId), id(req.params.id)],
    );
    const d = rows[0];
    if (!d?.storage_key) throw errors.notFound('Document not found');
    await audit(pool, req, 'SELLER_DOCUMENT_VIEWED', 'seller_verification', req.params.docId!);
    const out = await getStorage().readPrivate(d.storage_key, d.content_type).catch(() => {
      throw errors.notFound('The file is missing from storage');
    });
    // ?link=1 lets the SPA (which authenticates with a Bearer header, not cookies) receive the short-lived signed URL as JSON.
    if ('url' in out) return req.query.link === '1' ? res.json({ url: out.url }) : res.redirect(302, out.url);
    res.setHeader('Content-Type', d.content_type);
    res.setHeader('Content-Disposition', `inline; filename="${d.file_name.replace(/[^\w.-]/g, '_')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    out.stream.pipe(res);
  });

  r.post('/sellers/:id/decision', validateBody(sellerDecisionSchema), async (req, res) => {
    const sellerId = id(req.params.id, 'Seller not found');
    const { decision, reason } = req.body as z.infer<typeof sellerDecisionSchema>;
    const transitions = { APPROVE: ['PENDING', 'REJECTED'], REJECT: ['PENDING'], SUSPEND: ['APPROVED'], REINSTATE: ['SUSPENDED'] } as const;
    const target = { APPROVE: 'APPROVED', REJECT: 'REJECTED', SUSPEND: 'SUSPENDED', REINSTATE: 'APPROVED' } as const;
    let mail: (() => Promise<void>) | null = null;
    await withTransaction(async (db) => {
      const { rows } = await db.query(`SELECT s.status, s.business_name, u.email, u.full_name FROM sellers s JOIN users u ON u.id = s.user_id WHERE s.id = $1 FOR UPDATE OF s`, [sellerId]);
      const s = rows[0];
      if (!s) throw errors.notFound('Seller not found');
      if (!(transitions[decision] as readonly string[]).includes(s.status)) throw new AppError(409, 'CONFLICT', `Can’t ${decision.toLowerCase()} a seller who is ${s.status.toLowerCase()}.`);
      await db.query(
        `UPDATE sellers SET status = $2::seller_status,
                rejection_reason = CASE WHEN $2::seller_status IN ('REJECTED','SUSPENDED') THEN $3 ELSE NULL END,
                approved_by = CASE WHEN $2::seller_status = 'APPROVED' THEN $4::uuid ELSE approved_by END,
                approved_at = CASE WHEN $2::seller_status = 'APPROVED' THEN coalesce(approved_at, now()) ELSE approved_at END
          WHERE id = $1`,
        [sellerId, target[decision], reason ?? null, requireAuth(req).userId],
      );
      if (decision === 'APPROVE') {
        await db.query(`UPDATE seller_verifications SET status = 'APPROVED', reviewed_by = $2, reviewed_at = now() WHERE seller_id = $1 AND status = 'PENDING'`, [sellerId, requireAuth(req).userId]);
      }
      await audit(db, req, `SELLER_${decision}`, 'seller', sellerId, { status: s.status }, { status: target[decision], reason });
      const msg = {
        APPROVE: ['Your business is approved', 'You can now submit listings for review and start selling on ThreadKart.'],
        REJECT: ['Your seller application was not approved', reason!],
        SUSPEND: ['Your seller account is suspended', `${reason} Your listings are hidden until this is resolved.`],
        REINSTATE: ['Your seller account is active again', 'Your approved listings are visible to shoppers again.'],
      }[decision];
      await notifySeller(db, sellerId, { type: `SELLER_${decision}`, title: msg[0]!, body: msg[1], link: '/seller' });
      mail = () => sendMail(actionEmail({ to: s.email, subject: msg[0]!, greeting: `Hi ${s.full_name},`, body: msg[1]!, cta: 'Open seller dashboard', url: `${env.appBaseUrl}/seller`, footer: 'Questions? Reply to this email.' }));
    });
    if (mail) await (mail as () => Promise<void>)().catch((err) => logger.error({ err }, 'seller decision email failed'));
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- users
  r.get('/users', async (req, res) => {
    const p = page(req);
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.full_name AS "fullName", u.role, u.status, u.email_verified_at IS NOT NULL AS "emailVerified",
              u.created_at AS "createdAt", u.last_login_at AS "lastLoginAt", u.suspended_reason AS "suspendedReason",
              (SELECT count(*)::int FROM orders o WHERE o.user_id = u.id AND o.confirmed_at IS NOT NULL) AS orders,
              count(*) OVER()::int AS total_count
         FROM users u
        WHERE ($1::user_role IS NULL OR u.role = $1::user_role) AND ($2::user_status IS NULL OR u.status = $2::user_status)
          AND ($3::text IS NULL OR u.email ILIKE '%' || $3 || '%' OR u.full_name ILIKE '%' || $3 || '%')
        ORDER BY u.created_at DESC LIMIT 25 OFFSET $4`,
      [enumParam(req.query.role), enumParam(req.query.status), str(req.query.q), (p - 1) * 25],
    );
    res.json(paged(rows, p, 25));
  });

  r.post('/users/:id/action', validateBody(userActionSchema), async (req, res) => {
    const userId = id(req.params.id, 'User not found');
    const { decision, reason } = req.body as z.infer<typeof userActionSchema>;
    if (userId === requireAuth(req).userId) throw new AppError(409, 'CONFLICT', 'You can’t change your own account status.');
    await withTransaction(async (db) => {
      const { rows } = await db.query(`SELECT role, status FROM users WHERE id = $1 FOR UPDATE`, [userId]);
      const u = rows[0];
      if (!u) throw errors.notFound('User not found');
      if (u.role === 'ADMIN') throw errors.forbidden('Administrator accounts are managed with the create-admin script.');
      const to = decision === 'SUSPEND' ? 'SUSPENDED' : 'ACTIVE';
      if (u.status === to) return;
      await db.query(`UPDATE users SET status = $2::user_status, suspended_reason = $3 WHERE id = $1`, [userId, to, decision === 'SUSPEND' ? reason : null]);
      if (decision === 'SUSPEND') await revokeAllUserSessions(db, userId, 'ADMIN'); // signs them out everywhere within 15 min
      await audit(db, req, `USER_${decision}`, 'user', userId, { status: u.status }, { status: to, reason });
    });
    res.json({ ok: true });
  });

  /**
   * Sends a user a single-use link to choose a new password (for someone locked out). Admins never
   * see or set passwords. Outside production the link is also returned, because development has no
   * email delivery; in production it only goes to the user's inbox.
   */
  r.post('/users/:id/password-reset', async (req, res) => {
    const userId = id(req.params.id, 'User not found');
    if (userId === requireAuth(req).userId) throw new AppError(409, 'CONFLICT', 'Change your own password from Profile & password.');
    const resetUrl = await withTransaction(async (db) => {
      const { rows } = await db.query(`SELECT email, full_name, role, status FROM users WHERE id = $1`, [userId]);
      const u = rows[0];
      if (!u) throw errors.notFound('User not found');
      if (u.role === 'ADMIN') throw errors.forbidden('Administrator accounts are managed with the create-admin script.');
      if (u.status !== 'ACTIVE') throw new AppError(409, 'CONFLICT', 'Reactivate the account before sending a password reset.');
      const url = await sendPasswordReset(db, { id: userId, email: u.email, fullName: u.full_name }, 'ADMIN');
      await audit(db, req, 'USER_PASSWORD_RESET_SENT', 'user', userId, undefined, { email: u.email });
      return url;
    });
    res.json({ ok: true, ...(env.isProd ? {} : { resetUrl }) });
  });

  // ---------------------------------------------------------------- products
  r.get('/products', async (req, res) => {
    const p = page(req);
    const status = enumParam(req.query.status) ?? 'PENDING_REVIEW';
    const { rows } = await pool.query(
      `SELECT p.id, p.name, p.status, p.submitted_at AS "submittedAt", p.published_at AS "publishedAt", p.rejection_reason AS "rejectionReason",
              s.business_name AS seller, s.slug AS "sellerSlug", c.name AS category,
              (SELECT url FROM product_images WHERE product_id = p.id ORDER BY is_primary DESC, sort_order LIMIT 1) AS image,
              (SELECT count(*)::int FROM product_images WHERE product_id = p.id) AS images,
              count(*) OVER()::int AS total_count
         FROM products p JOIN sellers s ON s.id = p.seller_id JOIN categories c ON c.id = p.category_id
        WHERE p.status = $1::product_status AND ($2::text IS NULL OR p.name ILIKE '%' || $2 || '%' OR s.business_name ILIKE '%' || $2 || '%')
        ORDER BY p.submitted_at ASC NULLS LAST, p.updated_at DESC LIMIT 25 OFFSET $3`,
      [status, str(req.query.q), (p - 1) * 25],
    );
    res.json(paged(rows, p, 25));
  });

  r.get('/products/:id', async (req, res) => {
    res.json({ product: await editableProduct(null, id(req.params.id, 'Product not found')) });
  });

  r.post('/products/:id/decision', validateBody(productDecisionSchema), async (req, res) => {
    const productId = id(req.params.id, 'Product not found');
    const { decision, reason } = req.body as z.infer<typeof productDecisionSchema>;
    await withTransaction(async (db) => {
      const { rows } = await db.query(`SELECT status, name, seller_id FROM products WHERE id = $1 FOR UPDATE`, [productId]);
      const p = rows[0];
      if (!p) throw errors.notFound('Product not found');
      const from = { APPROVE: 'PENDING_REVIEW', REJECT: 'PENDING_REVIEW', TAKEDOWN: 'ACTIVE' }[decision];
      if (p.status !== from) throw new AppError(409, 'CONFLICT', `This listing is ${p.status.toLowerCase().replace('_', ' ')}.`);
      const to = decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED';
      await db.query(
        `UPDATE products SET status = $2::product_status, rejection_reason = $3, reviewed_by = $4, reviewed_at = now(),
                published_at = CASE WHEN $2::product_status = 'ACTIVE' THEN coalesce(published_at, now()) ELSE published_at END
          WHERE id = $1`,
        [productId, to, decision === 'APPROVE' ? null : reason, requireAuth(req).userId],
      );
      await audit(db, req, `PRODUCT_${decision}`, 'product', productId, { status: p.status }, { status: to, reason });
      await notifySeller(db, p.seller_id, {
        type: `PRODUCT_${decision}`,
        title: decision === 'APPROVE' ? `“${p.name}” is live` : decision === 'REJECT' ? `“${p.name}” needs changes` : `“${p.name}” was taken down`,
        body: decision === 'APPROVE' ? 'Shoppers can now find and buy this fabric.' : reason,
        link: `/seller/products/${productId}`,
      });
    });
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- reviews
  r.get('/reviews', async (req, res) => {
    const p = page(req);
    const { rows } = await pool.query(
      `SELECT r.id, r.rating, r.title, r.body, r.status, r.created_at AS "createdAt", p.id AS "productId", p.name AS product, u.full_name AS author,
              count(*) OVER()::int AS total_count
         FROM reviews r JOIN products p ON p.id = r.product_id JOIN users u ON u.id = r.user_id
        WHERE r.status = coalesce($1::review_state, 'PENDING') ORDER BY r.created_at LIMIT 25 OFFSET $2`,
      [enumParam(req.query.status), (p - 1) * 25],
    );
    res.json(paged(rows, p, 25));
  });

  r.post('/reviews/:id/decision', validateBody(reviewDecisionSchema), async (req, res) => {
    const reviewId = id(req.params.id, 'Review not found');
    await withTransaction(async (db) => {
      const { rows } = await db.query(`SELECT status, product_id FROM reviews WHERE id = $1 FOR UPDATE`, [reviewId]);
      if (!rows[0]) throw errors.notFound('Review not found');
      const to = req.body.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      await db.query(`UPDATE reviews SET status = $2::review_state, moderated_by = $3 WHERE id = $1`, [reviewId, to, requireAuth(req).userId]);
      await recomputeRating(db, rows[0].product_id);
      await audit(db, req, `REVIEW_${req.body.decision}`, 'review', reviewId, { status: rows[0].status }, { status: to });
    });
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- orders
  r.get('/orders', async (req, res) => {
    const p = page(req);
    const q = str(req.query.q);
    const { rows } = await pool.query(
      `SELECT o.id, o.order_number AS "orderNumber", o.status, o.placed_at AS "placedAt", o.grand_total::float8 AS "grandTotal", u.email AS customer,
              (SELECT count(*)::int FROM seller_orders so WHERE so.order_id = o.id) AS sellers,
              (SELECT status FROM payments WHERE order_id = o.id ORDER BY created_at DESC LIMIT 1) AS "paymentStatus",
              count(*) OVER()::int AS total_count
         FROM orders o JOIN users u ON u.id = o.user_id
        WHERE ($1::order_status IS NULL OR o.status = $1::order_status) AND ($2::text IS NULL OR o.order_number ILIKE '%' || $2 || '%' OR u.email ILIKE '%' || $2 || '%')
        ORDER BY o.placed_at DESC LIMIT 25 OFFSET $3`,
      [enumParam(req.query.status), q, (p - 1) * 25],
    );
    res.json(paged(rows, p, 25));
  });

  r.get('/orders/:id', async (req, res) => {
    const orderId = id(req.params.id, 'Order not found');
    const [order, customer] = await Promise.all([
      orderDetail(null, orderId),
      pool.query(`SELECT u.full_name AS name, u.email FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = $1`, [orderId]),
    ]);
    res.json({ order, customer: customer.rows[0] });
  });

  // ---------------------------------------------------------------- categories
  r.get('/categories', async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT c.id, c.slug, c.name, c.description, c.tax_rate::float8 AS "taxRate", c.sort_order AS "sortOrder", c.is_active AS "isActive",
              pc.slug AS "parentSlug", (SELECT count(*)::int FROM products p WHERE p.category_id = c.id) AS products
         FROM categories c LEFT JOIN categories pc ON pc.id = c.parent_id
        ORDER BY coalesce(pc.sort_order, c.sort_order), pc.slug NULLS FIRST, c.sort_order, c.name`,
    );
    res.json({ items: rows });
  });

  const saveCategory = async (req: Request, existingSlug: string | null) => {
    const c = req.body as z.infer<typeof categoryInputSchema>;
    const slug = c.slug ?? c.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return withTransaction(async (db) => {
      let parentId: number | null = null;
      if (c.parentSlug) {
        const { rows } = await db.query<{ id: number; parent_id: number | null }>('SELECT id, parent_id FROM categories WHERE slug = $1', [c.parentSlug]);
        if (!rows[0]) throw new AppError(400, 'VALIDATION_ERROR', 'Parent category not found');
        if (rows[0].parent_id !== null) throw new AppError(400, 'VALIDATION_ERROR', 'Categories can be at most two levels deep');
        if (c.parentSlug === existingSlug) throw new AppError(400, 'VALIDATION_ERROR', 'A category can’t be its own parent');
        parentId = rows[0].id;
      }
      try {
        if (existingSlug) {
          const { rows: before } = await db.query('SELECT * FROM categories WHERE slug = $1 FOR UPDATE', [existingSlug]);
          if (!before[0]) throw errors.notFound('Category not found');
          await db.query(
            `UPDATE categories SET name=$2, slug=$3, parent_id=$4, description=$5, tax_rate=$6, sort_order=$7, is_active=$8 WHERE slug = $1`,
            [existingSlug, c.name, slug, parentId, c.description ?? null, c.taxRate, c.sortOrder, c.isActive],
          );
          await audit(db, req, 'CATEGORY_UPDATED', 'category', slug, { name: before[0].name, taxRate: before[0].tax_rate, isActive: before[0].is_active }, c);
        } else {
          await db.query(
            `INSERT INTO categories (name, slug, parent_id, description, tax_rate, sort_order, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [c.name, slug, parentId, c.description ?? null, c.taxRate, c.sortOrder, c.isActive],
          );
          await audit(db, req, 'CATEGORY_CREATED', 'category', slug, undefined, c);
        }
      } catch (err) {
        if ((err as pg.DatabaseError).code === '23505') throw new AppError(409, 'CONFLICT', 'A category with that name or slug already exists.');
        throw err;
      }
      return slug;
    });
  };
  r.post('/categories', validateBody(categoryInputSchema), async (req, res) => {
    res.status(201).json({ slug: await saveCategory(req, null) });
  });
  r.put('/categories/:slug', validateBody(categoryInputSchema), async (req, res) => {
    res.json({ slug: await saveCategory(req, String(req.params.slug).slice(0, 100)) });
  });

  // ---------------------------------------------------------------- disputes
  r.get('/disputes', async (req, res) => {
    const p = page(req);
    const { rows } = await pool.query(
      `SELECT d.id, d.subject, d.description, d.status, d.resolution, d.created_at AS "createdAt", o.id AS "orderId", o.order_number AS "orderNumber",
              u.email AS customer, s.business_name AS seller, count(*) OVER()::int AS total_count
         FROM disputes d JOIN orders o ON o.id = d.order_id JOIN users u ON u.id = d.raised_by
         LEFT JOIN seller_orders so ON so.id = d.seller_order_id LEFT JOIN sellers s ON s.id = so.seller_id
        WHERE ($1::dispute_status IS NULL OR d.status = $1::dispute_status)
        ORDER BY CASE d.status WHEN 'OPEN' THEN 0 WHEN 'IN_REVIEW' THEN 1 ELSE 2 END, d.created_at DESC LIMIT 25 OFFSET $2`,
      [enumParam(req.query.status), (p - 1) * 25],
    );
    res.json(paged(rows, p, 25));
  });

  r.patch('/disputes/:id', validateBody(disputeUpdateSchema), async (req, res) => {
    const disputeId = id(req.params.id, 'Dispute not found');
    await withTransaction(async (db) => {
      const { rows } = await db.query(`SELECT d.status, d.raised_by, d.order_id, o.order_number FROM disputes d JOIN orders o ON o.id = d.order_id WHERE d.id = $1 FOR UPDATE OF d`, [disputeId]);
      const d = rows[0];
      if (!d) throw errors.notFound('Dispute not found');
      await db.query(`UPDATE disputes SET status = $2::dispute_status, resolution = coalesce($3, resolution), assigned_to = $4 WHERE id = $1`, [disputeId, req.body.status, req.body.resolution ?? null, requireAuth(req).userId]);
      await audit(db, req, `DISPUTE_${req.body.status}`, 'dispute', disputeId, { status: d.status }, req.body);
      await notify(db, {
        userId: d.raised_by,
        type: 'DISPUTE_UPDATED',
        title: `Your issue with ${d.order_number} is ${req.body.status === 'IN_REVIEW' ? 'being reviewed' : req.body.status.toLowerCase()}`,
        body: req.body.resolution,
        link: `/account/orders/${d.order_id}`,
      });
    });
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- audit log
  r.get('/audit', async (req, res) => {
    const p = page(req);
    const { rows } = await pool.query(
      `SELECT a.id, a.action, a.entity_type AS "entityType", a.entity_id AS "entityId", a.actor_role AS "actorRole", u.email AS actor,
              a.before_data AS before, a.after_data AS after, host(a.ip_address) AS ip, a.created_at AS "createdAt", count(*) OVER()::int AS total_count
         FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
        WHERE ($1::text IS NULL OR a.action ILIKE $1 || '%') AND ($2::text IS NULL OR a.entity_type = $2)
        ORDER BY a.created_at DESC, a.id DESC LIMIT 50 OFFSET $3`,
      [str(req.query.action, 60)?.toUpperCase() ?? null, str(req.query.entityType, 40), (p - 1) * 50],
    );
    res.json(paged(rows, p, 50));
  });

  return r;
}
