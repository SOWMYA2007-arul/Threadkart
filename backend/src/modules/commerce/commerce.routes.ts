/** Addresses, wishlist and cart (all require a signed-in customer). */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { addressSchema, cartAddSchema, cartUpdateSchema, MAX_SWATCHES_PER_ORDER, wishlistAddSchema, type Address, type Attribution } from '@threadkart/shared';
import { pool, type Queryable } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { ownActorHashes } from '../../lib/actor.js';
import { AppError, errors } from '../../lib/errors.js';
import { isValidQuantity } from '../../lib/pricing.js';
import { authenticate, requireAuth, requireRole } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { cardsByIds } from '../catalogue/catalogue.repo.js';
import { cartView } from './cart.service.js';

const MAX_ADDRESSES = 10;
const MAX_CART_LINES = 50;
const uuid = z.uuid();

/* eslint-disable @typescript-eslint/no-explicit-any */
const toAddress = (r: any): Address => ({
  id: r.id, label: r.label, recipientName: r.recipient_name, phone: r.phone, line1: r.line1, line2: r.line2,
  city: r.city, state: r.state, postalCode: r.postal_code, isDefault: r.is_default,
});
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * Cart/wishlist events are attributed to the search that led here, but only if that search was made by
 * this user or this browser (so nobody can inflate another search's conversion).
 */
async function productEvent(db: Queryable, req: Request, userId: string, productId: string, variantId: string | null, type: 'CART_ADD' | 'WISHLIST_ADD', attribution?: Attribution) {
  const own = ownActorHashes(req, userId);
  await db.query(
    `INSERT INTO product_events (actor_hash, product_id, variant_id, event_type, source, search_event_id)
     VALUES ($1, $2, $3, $4, $5, (SELECT se.id FROM search_events se WHERE se.id = $6 AND se.actor_hash = ANY($7::char(64)[])))`,
    [own[0], productId, variantId, type, attribution?.source ?? 'DIRECT', attribution?.searchEventId ?? null, own],
  );
}

export function commerceRouter(): Router {
  const r = Router();
  // Guard only this router's own paths (a bare r.use would also catch unrelated routes mounted later).
  r.use(['/users/me/addresses', '/wishlist', '/cart'], authenticate, requireRole('CUSTOMER'));

  // ---------------------------------------------------------------- addresses
  r.get('/users/me/addresses', async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, created_at', [requireAuth(req).userId]);
    res.json({ addresses: rows.map(toAddress) });
  });

  r.post('/users/me/addresses', validateBody(addressSchema), async (req, res) => {
    const { userId } = requireAuth(req);
    const a = req.body as z.output<typeof addressSchema>;
    const address = await withTransaction(async (db) => {
      const { rows: c } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM addresses WHERE user_id = $1', [userId]);
      if (c[0]!.n >= MAX_ADDRESSES) throw new AppError(409, 'CONFLICT', `You can save up to ${MAX_ADDRESSES} addresses.`);
      const makeDefault = a.isDefault || c[0]!.n === 0;
      if (makeDefault) await db.query('UPDATE addresses SET is_default = false WHERE user_id = $1', [userId]);
      const { rows } = await db.query(
        `INSERT INTO addresses (user_id, label, recipient_name, phone, line1, line2, city, state, postal_code, is_default)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [userId, a.label, a.recipientName, a.phone, a.line1, a.line2 ?? null, a.city, a.state, a.postalCode, makeDefault],
      );
      return toAddress(rows[0]);
    });
    res.status(201).json({ address });
  });

  r.put('/users/me/addresses/:id', validateBody(addressSchema), async (req, res) => {
    const { userId } = requireAuth(req);
    const id = uuid.safeParse(req.params.id);
    if (!id.success) throw errors.notFound('Address not found');
    const a = req.body as z.output<typeof addressSchema>;
    const address = await withTransaction(async (db) => {
      if (a.isDefault) await db.query('UPDATE addresses SET is_default = false WHERE user_id = $1 AND id <> $2', [userId, id.data]);
      const { rows } = await db.query(
        `UPDATE addresses SET label=$3, recipient_name=$4, phone=$5, line1=$6, line2=$7, city=$8, state=$9, postal_code=$10,
                is_default = CASE WHEN $11::boolean THEN true ELSE is_default END
          WHERE id = $1 AND user_id = $2 RETURNING *`,
        [id.data, userId, a.label, a.recipientName, a.phone, a.line1, a.line2 ?? null, a.city, a.state, a.postalCode, Boolean(a.isDefault)],
      );
      if (!rows[0]) throw errors.notFound('Address not found');
      return toAddress(rows[0]);
    });
    res.json({ address });
  });

  r.delete('/users/me/addresses/:id', async (req, res) => {
    const { userId } = requireAuth(req);
    const id = uuid.safeParse(req.params.id);
    if (!id.success) throw errors.notFound('Address not found');
    await withTransaction(async (db) => {
      const { rows } = await db.query('DELETE FROM addresses WHERE id = $1 AND user_id = $2 RETURNING is_default', [id.data, userId]);
      if (!rows[0]) throw errors.notFound('Address not found');
      if (rows[0].is_default) {
        await db.query(
          `UPDATE addresses SET is_default = true WHERE id = (SELECT id FROM addresses WHERE user_id = $1 ORDER BY created_at LIMIT 1)`,
          [userId],
        );
      }
    });
    res.status(204).end();
  });

  // ---------------------------------------------------------------- wishlist
  r.get('/wishlist', async (req, res) => {
    const { rows } = await pool.query<{ product_id: string }>(
      `SELECT wi.product_id FROM wishlists w JOIN wishlist_items wi ON wi.wishlist_id = w.id WHERE w.user_id = $1 ORDER BY wi.added_at DESC`,
      [requireAuth(req).userId],
    );
    const ids = rows.map((x) => x.product_id);
    res.json({ productIds: ids, items: await cardsByIds(pool, ids) });
  });

  r.post('/wishlist/items', validateBody(wishlistAddSchema), async (req, res) => {
    const { userId } = requireAuth(req);
    await withTransaction(async (db) => {
      const { rows: p } = await db.query(`SELECT 1 FROM products WHERE id = $1 AND status = 'ACTIVE'`, [req.body.productId]);
      if (!p[0]) throw errors.notFound('Product not found');
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO wishlists (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id RETURNING id`,
        [userId],
      );
      const ins = await db.query(`INSERT INTO wishlist_items (wishlist_id, product_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [rows[0]!.id, req.body.productId]);
      if (ins.rowCount) await productEvent(db, req, userId, req.body.productId, null, 'WISHLIST_ADD', req.body.attribution);
    });
    res.status(201).json({ saved: true });
  });

  r.delete('/wishlist/items/:productId', async (req, res) => {
    const id = uuid.safeParse(req.params.productId);
    if (!id.success) throw errors.notFound();
    await pool.query(
      `DELETE FROM wishlist_items wi USING wishlists w WHERE wi.wishlist_id = w.id AND w.user_id = $1 AND wi.product_id = $2`,
      [requireAuth(req).userId, id.data],
    );
    res.status(204).end();
  });

  // ---------------------------------------------------------------- cart
  r.get('/cart', async (req, res) => {
    const code = typeof req.query.coupon === 'string' ? req.query.coupon.trim().toUpperCase().slice(0, 40) : undefined;
    res.json(await cartView(pool, requireAuth(req).userId, code || undefined));
  });

  r.post('/cart/items', validateBody(cartAddSchema), async (req, res) => {
    const { userId } = requireAuth(req);
    const { variantId, quantity, swatch } = req.body as z.output<typeof cartAddSchema>;
    await withTransaction(async (db) => {
      const { rows } = await db.query(
        `SELECT v.id, v.product_id, v.moq::float8 AS moq, v.qty_step::float8 AS step, v.swatch_price,
                greatest(coalesce(i.quantity_on_hand - i.quantity_reserved, 0), 0)::float8 AS available
           FROM product_variants v
           JOIN products p ON p.id = v.product_id AND p.status = 'ACTIVE'
           JOIN sellers s ON s.id = p.seller_id AND s.status = 'APPROVED'
           LEFT JOIN inventory i ON i.variant_id = v.id
          WHERE v.id = $1 AND v.is_active`,
        [variantId],
      );
      const v = rows[0];
      if (!v) throw errors.notFound('This fabric is not available');
      if (v.available <= 0) throw new AppError(409, 'OUT_OF_STOCK', 'This colour is out of stock.');

      const { rows: cart } = await db.query<{ id: string }>(
        `INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET updated_at = now() RETURNING id`,
        [userId],
      );
      const cartId = cart[0]!.id;
      const { rows: lineCount } = await db.query<{ n: number; swatches: number }>(
        `SELECT count(*)::int AS n, count(*) FILTER (WHERE is_swatch)::int AS swatches FROM cart_items WHERE cart_id = $1`,
        [cartId],
      );

      if (swatch) {
        if (v.swatch_price === null) throw new AppError(409, 'CONFLICT', 'The seller doesn’t offer swatches of this fabric.');
        const { rowCount } = await db.query(`SELECT 1 FROM cart_items WHERE cart_id = $1 AND variant_id = $2 AND is_swatch`, [cartId, variantId]);
        if (rowCount) return; // already in cart: adding again is a no-op
        if (lineCount[0]!.swatches >= MAX_SWATCHES_PER_ORDER) throw new AppError(409, 'CONFLICT', `You can order up to ${MAX_SWATCHES_PER_ORDER} swatches at a time.`);
        if (lineCount[0]!.n >= MAX_CART_LINES) throw new AppError(409, 'CONFLICT', 'Your cart is full.');
        await db.query(`INSERT INTO cart_items (cart_id, variant_id, quantity, is_swatch) VALUES ($1, $2, 1, true)`, [cartId, variantId]);
      } else {
        const { rows: existing } = await db.query<{ quantity: number }>(
          `SELECT quantity::float8 AS quantity FROM cart_items WHERE cart_id = $1 AND variant_id = $2 AND NOT is_swatch FOR UPDATE`,
          [cartId, variantId],
        );
        const next = (existing[0]?.quantity ?? 0) + (quantity ?? v.moq);
        const ok = isValidQuantity(next, v.moq, v.step);
        if (!ok.ok) {
          throw new AppError(400, 'VALIDATION_ERROR', ok.code === 'BELOW_MOQ' ? `Minimum order is ${v.moq}.` : `Quantity must be in steps of ${v.step}.`, [
            { path: 'quantity', message: ok.code === 'BELOW_MOQ' ? `Minimum order is ${v.moq}` : `Use steps of ${v.step}` },
          ]);
        }
        if (next > v.available) throw new AppError(409, 'OUT_OF_STOCK', `Only ${v.available} available.`);
        if (existing[0]) {
          await db.query(`UPDATE cart_items SET quantity = $3 WHERE cart_id = $1 AND variant_id = $2 AND NOT is_swatch`, [cartId, variantId, next]);
        } else {
          if (lineCount[0]!.n >= MAX_CART_LINES) throw new AppError(409, 'CONFLICT', 'Your cart is full.');
          await db.query(`INSERT INTO cart_items (cart_id, variant_id, quantity) VALUES ($1, $2, $3)`, [cartId, variantId, next]);
        }
      }
      await productEvent(db, req, userId, v.product_id, variantId, 'CART_ADD', req.body.attribution);
    });
    res.status(201).json(await cartView(pool, userId));
  });

  r.patch('/cart/items/:id', validateBody(cartUpdateSchema), async (req, res) => {
    const { userId } = requireAuth(req);
    const id = uuid.safeParse(req.params.id);
    if (!id.success) throw errors.notFound('Cart item not found');
    const { rows } = await pool.query(
      `SELECT ci.is_swatch, v.moq::float8 AS moq, v.qty_step::float8 AS step FROM cart_items ci JOIN carts c ON c.id = ci.cart_id
         JOIN product_variants v ON v.id = ci.variant_id WHERE ci.id = $1 AND c.user_id = $2`,
      [id.data, userId],
    );
    if (!rows[0]) throw errors.notFound('Cart item not found');
    if (rows[0].is_swatch) throw new AppError(400, 'VALIDATION_ERROR', 'Swatches are always quantity 1.');
    const ok = isValidQuantity(req.body.quantity, rows[0].moq, rows[0].step);
    if (!ok.ok) {
      throw new AppError(400, 'VALIDATION_ERROR', ok.code === 'BELOW_MOQ' ? `Minimum order is ${rows[0].moq}.` : `Quantity must be in steps of ${rows[0].step}.`);
    }
    // Stock is re-checked when viewing the cart and atomically at checkout.
    await pool.query('UPDATE cart_items SET quantity = $2 WHERE id = $1', [id.data, req.body.quantity]);
    res.json(await cartView(pool, userId));
  });

  r.delete('/cart/items/:id', async (req, res) => {
    const { userId } = requireAuth(req);
    const id = uuid.safeParse(req.params.id);
    if (!id.success) throw errors.notFound('Cart item not found');
    await pool.query(`DELETE FROM cart_items ci USING carts c WHERE ci.cart_id = c.id AND c.user_id = $2 AND ci.id = $1`, [id.data, userId]);
    res.json(await cartView(pool, userId));
  });

  return r;
}
