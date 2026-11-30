import { Router } from 'express';
import { z } from 'zod';
import { cancelOrderSchema, checkoutSchema, disputeCreateSchema, returnRequestSchema } from '@threadkart/shared';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { AppError } from '../../lib/errors.js';
import { notifyAdmins } from '../seller/context.js';
import { errors } from '../../lib/errors.js';
import { authenticate, requireAuth, requireRole } from '../../middleware/auth.js';
import { createLimiter } from '../../middleware/rateLimit.js';
import { validateBody } from '../../middleware/validate.js';
import { cancelOrder, checkout, listOrders, orderDetail, paymentSessionFor, requestReturn } from './orders.service.js';

const uuid = z.uuid();
const idParam = (raw: unknown) => {
  const r = uuid.safeParse(raw);
  if (!r.success) throw errors.notFound('Order not found');
  return r.data;
};

export function ordersRouter(): Router {
  const r = Router();
  r.use(['/checkout', '/orders'], authenticate, requireRole('CUSTOMER'));
  const checkoutLimiter = createLimiter({ windowMs: 60_000, limit: 10, keyPrefix: 'checkout', key: 'user' });

  r.post('/checkout', checkoutLimiter, validateBody(checkoutSchema), async (req, res) => {
    res.status(201).json(await checkout({ userId: requireAuth(req).userId, ...req.body }));
  });

  r.get('/orders', async (req, res) => {
    const page = Math.max(1, Math.min(200, Number(req.query.page) || 1));
    const { items, total } = await listOrders(requireAuth(req).userId, page);
    res.json({ items, total, page, pageCount: Math.max(1, Math.ceil(total / 10)) });
  });

  r.get('/orders/:id', async (req, res) => {
    res.json({ order: await orderDetail(requireAuth(req).userId, idParam(req.params.id)) });
  });

  /** Re-open payment for a PENDING order (retry after a failed attempt). */
  r.get('/orders/:id/payment', async (req, res) => {
    res.json({ payment: await paymentSessionFor(idParam(req.params.id), requireAuth(req).userId) });
  });

  r.post('/orders/:id/cancel', validateBody(cancelOrderSchema), async (req, res) => {
    const { userId } = requireAuth(req);
    const id = idParam(req.params.id);
    await cancelOrder(userId, id, req.body.reason, req.body.sellerOrderId);
    res.json({ order: await orderDetail(userId, id) });
  });

  r.post('/orders/:id/returns', validateBody(returnRequestSchema), async (req, res) => {
    const { userId } = requireAuth(req);
    const id = idParam(req.params.id);
    await requestReturn(userId, id, req.body.orderItemId, req.body.quantity, req.body.reason);
    res.status(201).json({ order: await orderDetail(userId, id) });
  });

  /** Raise an issue with an order for the ThreadKart team (one open issue per order). */
  r.get('/orders/:id/disputes', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT d.id, d.subject, d.description, d.status, d.resolution, d.created_at AS "createdAt" FROM disputes d
        JOIN orders o ON o.id = d.order_id WHERE o.id = $1 AND o.user_id = $2 ORDER BY d.created_at DESC`,
      [idParam(req.params.id), requireAuth(req).userId],
    );
    res.json({ items: rows });
  });

  r.post('/orders/:id/disputes', validateBody(disputeCreateSchema), async (req, res) => {
    const { userId } = requireAuth(req);
    const orderId = idParam(req.params.id);
    await withTransaction(async (db) => {
      const { rows } = await db.query(`SELECT order_number, status FROM orders WHERE id = $1 AND user_id = $2`, [orderId, userId]);
      if (!rows[0]) throw errors.notFound('Order not found');
      if (rows[0].status === 'PENDING') throw new AppError(409, 'CONFLICT', 'Complete or cancel the payment first.');
      const { rowCount } = await db.query(`SELECT 1 FROM disputes WHERE order_id = $1 AND status IN ('OPEN','IN_REVIEW')`, [orderId]);
      if (rowCount) throw new AppError(409, 'CONFLICT', 'You already have an open issue for this order.');
      if (req.body.sellerOrderId) {
        const { rowCount: ok } = await db.query('SELECT 1 FROM seller_orders WHERE id = $1 AND order_id = $2', [req.body.sellerOrderId, orderId]);
        if (!ok) throw new AppError(400, 'VALIDATION_ERROR', 'That shipment is not part of this order.');
      }
      await db.query(
        `INSERT INTO disputes (order_id, seller_order_id, raised_by, subject, description) VALUES ($1, $2, $3, $4, $5)`,
        [orderId, req.body.sellerOrderId ?? null, userId, req.body.subject, req.body.description],
      );
      await notifyAdmins(db, { type: 'DISPUTE_OPENED', title: `Issue raised on ${rows[0].order_number}`, body: req.body.subject, link: '/admin/orders?tab=disputes' });
    });
    res.status(201).json({ ok: true });
  });

  return r;
}
