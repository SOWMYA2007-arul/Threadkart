/**
 * Order lifecycle.
 *
 *  checkout()         cart -> PENDING order, stock RESERVED, gateway order created     (1 transaction)
 *  confirmPayment()   PENDING -> CONFIRMED, reserved stock becomes SOLD               (1 transaction, idempotent)
 *  expirePending()    PENDING past reservation_expires_at -> CANCELLED, stock released
 *  cancel()           customer cancels before dispatch -> stock restocked, refund issued
 *  requestReturn()    delivered item -> return request for the seller (processed in Phase 4)
 *
 * Concurrency: every stock change locks the affected inventory rows with
 * SELECT ... FOR UPDATE in variant-id order (a fixed order prevents deadlocks), and the
 * DB CHECK (reserved <= on_hand) makes overselling impossible even if code is wrong.
 */
import type { CheckoutResponse, OrderDetail, OrderStatus, OrderSummary, PaymentSession } from '@threadkart/shared';
import { deliveryWindow, formatDeliveryWindow, parseLocation, RETURN_WINDOW_DAYS } from '@threadkart/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { pool, type Queryable } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { hmacHex } from '../../lib/crypto.js';
import { AppError, errors } from '../../lib/errors.js';
import { actionEmail, sendMail } from '../../lib/mailer.js';
import { round2, toPaise } from '../../lib/pricing.js';
import { findCoupon, loadCartRows, priceCart, variantLabel, type LoadedCoupon } from '../commerce/cart.service.js';
import { notify, notifySeller } from '../notifications/notify.js';
import { getPaymentProvider } from '../payments/provider.js';

const STATUS_RANK: Record<OrderStatus, number> = {
  PENDING: 0, CONFIRMED: 1, PROCESSING: 2, SHIPPED: 3, DELIVERED: 4, RETURN_REQUESTED: 5, RETURNED: 6, REFUNDED: 7, CANCELLED: 8,
};
const CANCELLABLE: OrderStatus[] = ['PENDING', 'CONFIRMED', 'PROCESSING'];

/** Order status shown to the customer, derived from its seller orders. */
export function rollUpStatus(statuses: OrderStatus[]): OrderStatus {
  const live = statuses.filter((s) => s !== 'CANCELLED');
  if (!live.length) return 'CANCELLED';
  if (live.includes('RETURN_REQUESTED')) return 'RETURN_REQUESTED';
  return live.reduce((min, s) => (STATUS_RANK[s] < STATUS_RANK[min] ? s : min), live[0]!);
}

export async function refreshOrderStatus(db: Queryable, orderId: string) {
  const { rows } = await db.query<{ status: OrderStatus }>('SELECT status FROM seller_orders WHERE order_id = $1', [orderId]);
  const status = rollUpStatus(rows.map((r) => r.status));
  await db.query(
    `UPDATE orders SET status = $2::order_status, cancelled_at = CASE WHEN $2::order_status = 'CANCELLED' THEN coalesce(cancelled_at, now()) ELSE cancelled_at END WHERE id = $1`,
    [orderId, status],
  );
  return status;
}

export async function setSellerOrderStatus(db: Queryable, sellerOrderIds: string[], to: OrderStatus, changedBy: string | null, note?: string) {
  if (!sellerOrderIds.length) return;
  await db.query(
    `WITH prev AS (SELECT id, status FROM seller_orders WHERE id = ANY($1::uuid[]))
     INSERT INTO order_status_history (seller_order_id, from_status, to_status, changed_by, note)
     SELECT id, status, $2::order_status, $3::uuid, $4::text FROM prev`,
    [sellerOrderIds, to, changedBy, note ?? null],
  );
  await db.query('UPDATE seller_orders SET status = $2::order_status WHERE id = ANY($1::uuid[])', [sellerOrderIds, to]);
}

/** Locks inventory rows for the given variants in a deterministic order. */
export async function lockInventory(db: Queryable, variantIds: string[]) {
  const ids = [...new Set(variantIds)].sort();
  if (ids.length) await db.query('SELECT variant_id FROM inventory WHERE variant_id = ANY($1::uuid[]) ORDER BY variant_id FOR UPDATE', [ids]);
}

/** Standard (non-swatch) quantities per variant for a set of seller orders. */
async function stockLines(db: Queryable, sellerOrderIds: string[]) {
  const { rows } = await db.query<{ variant_id: string; qty: number }>(
    `SELECT variant_id, sum(quantity)::float8 AS qty FROM order_items
      WHERE seller_order_id = ANY($1::uuid[]) AND NOT is_swatch AND variant_id IS NOT NULL
      GROUP BY variant_id ORDER BY variant_id`,
    [sellerOrderIds],
  );
  return rows;
}

// ---------------------------------------------------------------------------- checkout

export interface CheckoutArgs {
  userId: string;
  addressId: string;
  couponCode?: string;
  idempotencyKey: string;
}

async function paymentSession(db: Queryable, orderId: string, userId: string): Promise<PaymentSession> {
  const { rows } = await db.query(
    `SELECT p.provider, p.provider_order_id, p.amount::float8 AS amount, o.reservation_expires_at, u.full_name, u.email, u.phone
       FROM payments p JOIN orders o ON o.id = p.order_id JOIN users u ON u.id = o.user_id
      WHERE p.order_id = $1 AND o.user_id = $2 ORDER BY p.created_at DESC LIMIT 1`,
    [orderId, userId],
  );
  const r = rows[0];
  if (!r) throw errors.notFound('Payment not found');
  const provider = getPaymentProvider();
  return {
    provider: r.provider,
    keyId: provider.publicKey,
    providerOrderId: r.provider_order_id,
    amountPaise: toPaise(r.amount),
    currency: 'INR',
    expiresAt: new Date(r.reservation_expires_at).toISOString(),
    prefill: { name: r.full_name, email: r.email, contact: r.phone },
  };
}

export async function checkout(args: CheckoutArgs): Promise<CheckoutResponse> {
  const { rows: users } = await pool.query('SELECT email_verified_at FROM users WHERE id = $1', [args.userId]);
  if (!users[0]?.email_verified_at) throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Please verify your email address before placing an order.');

  // Idempotency: same key -> same order (e.g. double click, network retry).
  const { rows: existing } = await pool.query<{ id: string; order_number: string; grand_total: number; status: OrderStatus }>(
    `SELECT id, order_number, grand_total::float8 AS grand_total, status FROM orders WHERE user_id = $1 AND idempotency_key = $2`,
    [args.userId, args.idempotencyKey],
  );
  if (existing[0]) {
    const o = existing[0];
    if (o.status !== 'PENDING') throw new AppError(409, 'CONFLICT', `Order ${o.order_number} was already placed.`);
    return { orderId: o.id, orderNumber: o.order_number, grandTotal: o.grand_total, payment: await paymentSession(pool, o.id, args.userId) };
  }

  const provider = getPaymentProvider();
  const result = await withTransaction(async (db) => {
    const { rows: addr } = await db.query('SELECT * FROM addresses WHERE id = $1 AND user_id = $2', [args.addressId, args.userId]);
    if (!addr[0]) throw new AppError(400, 'VALIDATION_ERROR', 'Choose a delivery address', [{ path: 'addressId', message: 'Choose a delivery address' }]);
    const a = addr[0];

    // Lock stock rows first, then read the cart: availability below is now stable.
    const { rows: ids } = await db.query<{ variant_id: string }>(
      `SELECT ci.variant_id FROM cart_items ci JOIN carts c ON c.id = ci.cart_id WHERE c.user_id = $1`,
      [args.userId],
    );
    if (!ids.length) throw new AppError(409, 'CART_INVALID', 'Your cart is empty.');
    await lockInventory(db, ids.map((r) => r.variant_id));
    const rows = await loadCartRows(db, args.userId);

    let coupon: LoadedCoupon | null = null;
    if (args.couponCode) {
      const c = await findCoupon(db, args.couponCode, args.userId);
      if (!c.coupon) throw new AppError(409, 'COUPON_INVALID', c.error!);
      coupon = c.coupon;
    }
    const priced = priceCart(rows, coupon);
    if (!priced.valid) {
      throw new AppError(
        409,
        'CART_INVALID',
        'Some items in your cart need attention before checkout.',
        priced.lines.filter((l) => l.issue).map((l) => ({ path: l.row.id, message: `${l.row.product_name}: ${l.issue!.message}` })),
      );
    }
    if (coupon && priced.summary.discount === 0) throw new AppError(409, 'COUPON_INVALID', `Add items worth ₹${coupon.minOrderAmount} or more to use ${coupon.code}.`);

    const { rows: seq } = await db.query<{ n: string }>(`SELECT nextval('order_number_seq')::text AS n`);
    const orderNumber = `TK-${new Date().getFullYear()}-${seq[0]!.n.padStart(6, '0')}`;
    const s = priced.summary;
    const shippingAddress = {
      label: a.label, recipientName: a.recipient_name, phone: a.phone, line1: a.line1, line2: a.line2,
      city: a.city, state: a.state, postalCode: a.postal_code,
    };
    const expiresAt = new Date(Date.now() + env.RESERVATION_MINUTES * 60_000);
    const { rows: ord } = await db.query<{ id: string }>(
      `INSERT INTO orders (order_number, user_id, status, shipping_address, coupon_id, subtotal, shipping_total, tax_total,
                           discount_total, grand_total, reservation_expires_at, idempotency_key)
       VALUES ($1,$2,'PENDING',$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [orderNumber, args.userId, JSON.stringify(shippingAddress), coupon?.id ?? null, s.subtotalExTax, s.shipping, s.taxIncluded,
       s.discount, round2(s.subtotalExTax + s.shipping + s.taxIncluded - s.discount), expiresAt, args.idempotencyKey],
    );
    const orderId = ord[0]!.id;

    for (const g of priced.groups) {
      const { rows: so } = await db.query<{ id: string }>(
        `INSERT INTO seller_orders (order_id, seller_id, status, subtotal, shipping_total, tax_total, discount_total, delivery_eta_from, delivery_eta_to)
         VALUES ($1, $2, 'PENDING', $3, $4, $5, $6, $7, $8) RETURNING id`,
        [orderId, g.sellerId, g.subtotalExTax, g.shipping, g.taxIncluded, g.discount, ...(() => {
          const w = deliveryWindow(parseLocation(g.seller.location), { city: a.city, state: a.state });
          return [w.earliest, w.latest];
        })()],
      );
      const soId = so[0]!.id;
      await db.query(`INSERT INTO order_status_history (seller_order_id, from_status, to_status, note) VALUES ($1, NULL, 'PENDING', 'Order placed, awaiting payment')`, [soId]);
      for (const l of g.lines) {
        const r = l.row;
        await db.query(
          `INSERT INTO order_items (seller_order_id, variant_id, product_id, product_name, variant_label, sku, price_unit, unit_price,
                                    quantity, tax_rate, line_subtotal, line_tax, line_total, is_swatch)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [soId, r.variant_id, r.product_id, r.product_name, variantLabel(r), r.sku, r.price_unit, l.unitPrice, r.quantity,
           r.tax_rate, l.amounts.subtotal, l.amounts.tax, l.amounts.total, r.is_swatch],
        );
        if (!r.is_swatch) {
          // Reserve: the CHECK (reserved <= on_hand) is the last line of defence against overselling.
          await db.query('UPDATE inventory SET quantity_reserved = quantity_reserved + $2 WHERE variant_id = $1', [r.variant_id, r.quantity]);
          await db.query(
            `INSERT INTO stock_movements (variant_id, movement_type, quantity, reference_type, reference_id, created_by)
             VALUES ($1, 'RESERVE', $2, 'ORDER', $3, $4)`,
            [r.variant_id, r.quantity, orderId, args.userId],
          );
        }
      }
    }

    // Create the gateway order inside the transaction: if it fails, nothing is reserved.
    const gw = await provider.createOrder({ amountPaise: toPaise(s.grandTotal), receipt: orderNumber, notes: { orderId } });
    await db.query(`INSERT INTO payments (order_id, provider, provider_order_id, amount) VALUES ($1, $2, $3, $4)`, [orderId, provider.name, gw.id, s.grandTotal]);
    return { orderId, orderNumber, grandTotal: s.grandTotal };
  });

  return { ...result, payment: await paymentSession(pool, result.orderId, args.userId) };
}

export async function paymentSessionFor(orderId: string, userId: string): Promise<PaymentSession> {
  const { rows } = await pool.query(`SELECT status, reservation_expires_at FROM orders WHERE id = $1 AND user_id = $2`, [orderId, userId]);
  const o = rows[0];
  if (!o) throw errors.notFound('Order not found');
  if (o.status !== 'PENDING') throw new AppError(409, 'CONFLICT', 'This order does not need payment.');
  if (new Date(o.reservation_expires_at).getTime() <= Date.now()) throw new AppError(409, 'PAYMENT_EXPIRED', 'The payment window for this order has closed. Please place the order again.');
  return paymentSession(pool, orderId, userId);
}

// ---------------------------------------------------------------------------- confirm

export type ConfirmOutcome = 'CONFIRMED' | 'ALREADY_CONFIRMED' | 'LATE_PAYMENT_REFUNDED';

/**
 * Marks a captured payment and confirms the order. Safe to call any number of times
 * from the browser callback AND the webhook; only the first call changes anything.
 */
export async function confirmPayment(args: { providerOrderId: string; providerPaymentId: string; method: string | null; amountPaise: number }): Promise<{ orderId: string; outcome: ConfirmOutcome }> {
  const after: (() => Promise<void>)[] = [];
  const res = await withTransaction(async (db) => {
    const { rows } = await db.query(
      `SELECT p.id AS payment_id, p.status AS payment_status, p.amount::float8 AS amount, o.id AS order_id, o.status, o.user_id,
              o.order_number, o.coupon_id, o.grand_total::float8 AS grand_total, u.email, u.full_name
         FROM payments p JOIN orders o ON o.id = p.order_id JOIN users u ON u.id = o.user_id
        WHERE p.provider_order_id = $1
        FOR UPDATE OF p, o`,
      [args.providerOrderId],
    );
    const r = rows[0];
    if (!r) throw errors.notFound('Unknown payment order');
    if (args.amountPaise !== toPaise(r.amount)) {
      throw new AppError(400, 'PAYMENT_INVALID', 'Paid amount does not match the order total.');
    }
    if (r.payment_status === 'CAPTURED' || r.payment_status === 'REFUNDED' || r.payment_status === 'PARTIALLY_REFUNDED') {
      return { orderId: r.order_id as string, outcome: 'ALREADY_CONFIRMED' as const };
    }

    await db.query(
      `UPDATE payments SET status = 'CAPTURED', provider_payment_id = $2, method = $3, verified_at = now(), failure_reason = NULL WHERE id = $1`,
      [r.payment_id, args.providerPaymentId, args.method],
    );

    if (r.status === 'CANCELLED') {
      // Payment completed after the order expired: stock is gone, so refund in full.
      const { rows: rf } = await db.query<{ id: string }>(
        `INSERT INTO refunds (payment_id, amount, reason) VALUES ($1, $2, 'LATE_PAYMENT') RETURNING id`,
        [r.payment_id, r.amount],
      );
      await notify(db, { userId: r.user_id, type: 'REFUND_INITIATED', title: `Refund started for ${r.order_number}`, body: 'Your payment arrived after the order had expired, so we are refunding it in full.', link: `/account/orders/${r.order_id}` });
      after.push(() => issueRefund(rf[0]!.id));
      return { orderId: r.order_id as string, outcome: 'LATE_PAYMENT_REFUNDED' as const };
    }

    // Convert reservations into sales.
    const { rows: sos } = await db.query<{ id: string; seller_id: string }>('SELECT id, seller_id FROM seller_orders WHERE order_id = $1', [r.order_id]);
    const soIds = sos.map((s) => s.id);
    const lines = await stockLines(db, soIds);
    await lockInventory(db, lines.map((l) => l.variant_id));
    for (const l of lines) {
      await db.query(
        `UPDATE inventory SET quantity_on_hand = quantity_on_hand - $2, quantity_reserved = quantity_reserved - $2 WHERE variant_id = $1`,
        [l.variant_id, l.qty],
      );
      await db.query(
        `INSERT INTO stock_movements (variant_id, movement_type, quantity, reference_type, reference_id) VALUES ($1, 'SALE', $2, 'ORDER', $3)`,
        [l.variant_id, -l.qty, r.order_id],
      );
    }

    await setSellerOrderStatus(db, soIds, 'CONFIRMED', null, `Payment received${args.method ? ` (${args.method})` : ''}`);
    for (const so of sos) {
      const { rows: inv } = await db.query<{ n: string }>(`SELECT nextval('invoice_number_seq')::text AS n`);
      await db.query(`UPDATE seller_orders SET invoice_number = $2, invoiced_at = now() WHERE id = $1`, [so.id, `INV-${new Date().getFullYear()}-${inv[0]!.n.padStart(6, '0')}`]);
      await notifySeller(db, so.seller_id, { type: 'NEW_ORDER', title: `New order ${r.order_number}`, body: 'A customer has paid for an order. Prepare it for dispatch.', link: '/seller' });
    }
    await db.query(`UPDATE orders SET status = 'CONFIRMED', confirmed_at = now() WHERE id = $1`, [r.order_id]);

    if (r.coupon_id) {
      await db.query(`INSERT INTO coupon_redemptions (coupon_id, user_id, order_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [r.coupon_id, r.user_id, r.order_id]);
      await db.query(`UPDATE coupons SET used_count = used_count + 1 WHERE id = $1 AND (usage_limit IS NULL OR used_count < usage_limit)`, [r.coupon_id]);
    }

    // Purchased items leave the cart; anything else the shopper added meanwhile stays.
    await db.query(
      `DELETE FROM cart_items ci USING carts c, order_items oi, seller_orders so
        WHERE ci.cart_id = c.id AND c.user_id = $1 AND so.order_id = $2 AND oi.seller_order_id = so.id
          AND ci.variant_id = oi.variant_id AND ci.is_swatch = oi.is_swatch`,
      [r.user_id, r.order_id],
    );

    // Purchase demand for analytics (hashed actor, like every other event). Each line inherits the source and
    // search of this shopper's latest add-to-cart of the same variant (last-touch, 30-day window).
    await db.query(
      `INSERT INTO product_events (actor_hash, product_id, variant_id, event_type, source, search_event_id)
       SELECT $1, oi.product_id, oi.variant_id, 'PURCHASE', COALESCE(att.source, 'DIRECT'), att.search_event_id
         FROM order_items oi JOIN seller_orders so ON so.id = oi.seller_order_id
         LEFT JOIN LATERAL (
           SELECT pe.source, pe.search_event_id FROM product_events pe
            WHERE pe.actor_hash = $1 AND pe.variant_id = oi.variant_id AND pe.event_type = 'CART_ADD'
              AND pe.created_at > now() - interval '30 days'
            ORDER BY pe.created_at DESC LIMIT 1) att ON true
        WHERE so.order_id = $2 AND oi.product_id IS NOT NULL`,
      [hmacHex(env.ANALYTICS_HASH_SECRET, `u:${r.user_id}`), r.order_id],
    );

    // Low-stock alerts to sellers.
    const { rows: low } = await db.query(
      `SELECT DISTINCT p.seller_id, p.name, v.sku, (i.quantity_on_hand - i.quantity_reserved)::float8 AS available
         FROM inventory i JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id
        WHERE i.variant_id = ANY($1::uuid[]) AND i.quantity_on_hand - i.quantity_reserved <= i.low_stock_threshold`,
      [lines.map((l) => l.variant_id)],
    );
    for (const l of low) {
      await notifySeller(db, l.seller_id, { type: 'LOW_STOCK', title: `Low stock: ${l.name}`, body: `${l.sku} has ${l.available} left.`, link: '/seller' });
    }

    const { rows: eta } = await db.query<{ latest: string | null }>(`SELECT to_char(max(delivery_eta_to), 'YYYY-MM-DD') AS latest FROM seller_orders WHERE order_id = $1`, [r.order_id]);
    const arriving = eta[0]?.latest ? ` It should arrive by ${formatDeliveryWindow(eta[0].latest, eta[0].latest)}.` : '';
    await notify(db, { userId: r.user_id, type: 'ORDER_CONFIRMED', title: `Order ${r.order_number} confirmed`, body: `Payment of ₹${r.grand_total.toLocaleString('en-IN')} received.${arriving} We’ll let you know when it ships.`, link: `/account/orders/${r.order_id}` });
    after.push(() =>
      sendMail(actionEmail({
        to: r.email, subject: `Order ${r.order_number} confirmed`, greeting: `Hi ${r.full_name},`,
        body: `Thank you for your order. We have received your payment of ₹${r.grand_total.toLocaleString('en-IN')} and passed the order to the seller${sos.length > 1 ? 's' : ''}.`,
        cta: 'View order', url: `${env.appBaseUrl}/account/orders/${r.order_id}`, footer: 'You can cancel before the order is dispatched from the order page.',
      })),
    );
    return { orderId: r.order_id as string, outcome: 'CONFIRMED' as const };
  });
  for (const fn of after) await fn().catch((err) => logger.error({ err }, 'post-confirm task failed'));
  return res;
}

export async function recordPaymentFailure(providerOrderId: string, reason: string | undefined, providerPaymentId?: string) {
  await pool.query(
    `UPDATE payments SET status = CASE WHEN status IN ('CAPTURED','REFUNDED','PARTIALLY_REFUNDED') THEN status ELSE 'FAILED' END,
            attempts = attempts + 1, failure_reason = $2,
            provider_payment_id = coalesce(provider_payment_id, $3)
      WHERE provider_order_id = $1`,
    [providerOrderId, reason?.slice(0, 300) ?? 'Payment failed', providerPaymentId ?? null],
  );
}

// ---------------------------------------------------------------------------- refunds

/** Sends a pending refund to the gateway and records the outcome. */
export async function issueRefund(refundId: string): Promise<void> {
  const { rows } = await pool.query(
    `SELECT r.id, r.amount::float8 AS amount, p.provider_payment_id, p.id AS payment_id, p.amount::float8 AS paid, o.order_number, o.id AS order_id
       FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id
      WHERE r.id = $1 AND r.status = 'PENDING'`,
    [refundId],
  );
  const r = rows[0];
  if (!r) return;
  try {
    const out = await getPaymentProvider().refund(r.provider_payment_id, toPaise(r.amount), { orderNumber: r.order_number, refundId: r.id });
    await withTransaction(async (db) => {
      await db.query(`UPDATE refunds SET status = $2, provider_refund_id = $3 WHERE id = $1`, [r.id, out.status === 'failed' ? 'FAILED' : 'PROCESSED', out.id]);
      const { rows: tot } = await db.query<{ refunded: number }>(
        `SELECT coalesce(sum(amount), 0)::float8 AS refunded FROM refunds WHERE payment_id = $1 AND status <> 'FAILED'`,
        [r.payment_id],
      );
      await db.query(`UPDATE payments SET status = $2 WHERE id = $1`, [r.payment_id, tot[0]!.refunded >= r.paid - 0.005 ? 'REFUNDED' : 'PARTIALLY_REFUNDED']);
    });
  } catch (err) {
    logger.error({ err, refundId }, 'refund failed');
    await pool.query(`UPDATE refunds SET status = 'FAILED', failure_reason = $2 WHERE id = $1`, [r.id, (err as Error).message.slice(0, 300)]);
  }
}

// ---------------------------------------------------------------------------- expiry

/** Cancels unpaid orders whose reservation window has passed and frees their stock. */
export async function expirePendingOrders(limit = 50): Promise<number> {
  let expired = 0;
  for (;;) {
    const done = await withTransaction(async (db) => {
      const { rows } = await db.query<{ id: string; order_number: string; user_id: string }>(
        `SELECT id, order_number, user_id FROM orders
          WHERE status = 'PENDING' AND reservation_expires_at < now()
          ORDER BY reservation_expires_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
      );
      const o = rows[0];
      if (!o) return false;
      await releaseOrderStock(db, o.id, 'Payment not completed in time');
      await db.query(`UPDATE payments SET status = 'FAILED', failure_reason = coalesce(failure_reason, 'Expired') WHERE order_id = $1 AND status IN ('CREATED','FAILED')`, [o.id]);
      await db.query(`UPDATE orders SET status = 'CANCELLED', cancelled_at = now(), cancel_reason = 'PAYMENT_TIMEOUT' WHERE id = $1`, [o.id]);
      await notify(db, { userId: o.user_id, type: 'ORDER_CANCELLED', title: `Order ${o.order_number} expired`, body: 'Payment wasn’t completed in time, so the items were released. Your cart is unchanged.', link: '/cart' });
      return true;
    });
    if (!done) break;
    if (++expired >= limit) break;
  }
  return expired;
}

/** PENDING (unpaid) order: give back reserved stock and cancel all seller orders. */
async function releaseOrderStock(db: Queryable, orderId: string, note: string) {
  const { rows: sos } = await db.query<{ id: string }>(`SELECT id FROM seller_orders WHERE order_id = $1 AND status = 'PENDING'`, [orderId]);
  const lines = await stockLines(db, sos.map((s) => s.id));
  await lockInventory(db, lines.map((l) => l.variant_id));
  for (const l of lines) {
    await db.query('UPDATE inventory SET quantity_reserved = quantity_reserved - $2 WHERE variant_id = $1', [l.variant_id, l.qty]);
    await db.query(
      `INSERT INTO stock_movements (variant_id, movement_type, quantity, reference_type, reference_id, note) VALUES ($1, 'RELEASE', $2, 'ORDER', $3, $4)`,
      [l.variant_id, -l.qty, orderId, note],
    );
  }
  await setSellerOrderStatus(db, sos.map((s) => s.id), 'CANCELLED', null, note);
}

// ---------------------------------------------------------------------------- cancel

export async function cancelOrder(userId: string, orderId: string, reason: string, sellerOrderId?: string): Promise<void> {
  const refundIds: string[] = [];
  await withTransaction(async (db) => {
    const { rows } = await db.query(`SELECT id, status, order_number FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE`, [orderId, userId]);
    const o = rows[0];
    if (!o) throw errors.notFound('Order not found');

    if (o.status === 'PENDING') {
      if (sellerOrderId) throw new AppError(409, 'ORDER_NOT_CANCELLABLE', 'An unpaid order can only be cancelled as a whole.');
      await releaseOrderStock(db, orderId, `Cancelled by customer: ${reason}`);
      await db.query(`UPDATE payments SET status = 'FAILED', failure_reason = 'Cancelled before payment' WHERE order_id = $1 AND status IN ('CREATED','FAILED')`, [orderId]);
      await db.query(`UPDATE orders SET status = 'CANCELLED', cancelled_at = now(), cancel_reason = $2 WHERE id = $1`, [orderId, reason]);
      return;
    }

    const { rows: targets } = await db.query<{ id: string; seller_id: string; status: OrderStatus; refund: number }>(
      `SELECT so.id, so.seller_id, so.status,
              (SELECT coalesce(sum(line_total), 0) FROM order_items WHERE seller_order_id = so.id)::float8
                + so.shipping_total::float8 - so.discount_total::float8 AS refund
         FROM seller_orders so WHERE so.order_id = $1 AND ($2::uuid IS NULL OR so.id = $2) FOR UPDATE`,
      [orderId, sellerOrderId ?? null],
    );
    if (!targets.length) throw errors.notFound('Order not found');
    const blocked = targets.filter((t) => !CANCELLABLE.includes(t.status));
    if (sellerOrderId ? blocked.length : blocked.length === targets.length) {
      throw new AppError(409, 'ORDER_NOT_CANCELLABLE', 'This order has already been dispatched or closed and can’t be cancelled. You can request a return after delivery.');
    }
    const cancellable = targets.filter((t) => CANCELLABLE.includes(t.status));

    // Paid stock goes back on the shelf.
    const lines = await stockLines(db, cancellable.map((t) => t.id));
    await lockInventory(db, lines.map((l) => l.variant_id));
    for (const l of lines) {
      await db.query('UPDATE inventory SET quantity_on_hand = quantity_on_hand + $2 WHERE variant_id = $1', [l.variant_id, l.qty]);
      await db.query(
        `INSERT INTO stock_movements (variant_id, movement_type, quantity, reference_type, reference_id, note) VALUES ($1, 'RETURN', $2, 'ORDER', $3, 'Cancelled before dispatch')`,
        [l.variant_id, l.qty, orderId],
      );
    }
    await setSellerOrderStatus(db, cancellable.map((t) => t.id), 'CANCELLED', userId, `Cancelled by customer: ${reason}`);

    const { rows: pay } = await db.query<{ id: string }>(`SELECT id FROM payments WHERE order_id = $1 AND status IN ('CAPTURED','PARTIALLY_REFUNDED')`, [orderId]);
    for (const t of cancellable) {
      if (pay[0] && t.refund > 0) {
        const { rows: rf } = await db.query<{ id: string }>(
          `INSERT INTO refunds (payment_id, seller_order_id, amount, reason) VALUES ($1, $2, $3, 'CANCELLATION') RETURNING id`,
          [pay[0].id, t.id, round2(t.refund)],
        );
        refundIds.push(rf[0]!.id);
      }
      await notifySeller(db, t.seller_id, { type: 'ORDER_CANCELLED', title: `Order ${o.order_number} cancelled`, body: `The customer cancelled: ${reason}`, link: '/seller' });
    }
    const status = await refreshOrderStatus(db, orderId);
    if (status === 'CANCELLED') await db.query(`UPDATE orders SET cancel_reason = $2 WHERE id = $1`, [orderId, reason]);
    if (refundIds.length) {
      await notify(db, { userId, type: 'REFUND_INITIATED', title: `Refund started for ${o.order_number}`, body: 'Refunds usually reach your account in 5–7 working days.', link: `/account/orders/${orderId}` });
    }
  });
  for (const id of refundIds) await issueRefund(id);
}

// ---------------------------------------------------------------------------- returns

export async function requestReturn(userId: string, orderId: string, orderItemId: string, quantity: number, reason: string) {
  await withTransaction(async (db) => {
    const { rows } = await db.query(
      `SELECT oi.id, oi.quantity::float8 AS quantity, oi.is_swatch, so.id AS seller_order_id, so.status, so.seller_id, o.order_number,
              (SELECT max(h.created_at) FROM order_status_history h WHERE h.seller_order_id = so.id AND h.to_status = 'DELIVERED') AS delivered_at,
              (SELECT coalesce(sum(r.quantity), 0)::float8 FROM returns r WHERE r.order_item_id = oi.id AND r.status <> 'REJECTED') AS already
         FROM order_items oi JOIN seller_orders so ON so.id = oi.seller_order_id JOIN orders o ON o.id = so.order_id
        WHERE oi.id = $1 AND o.id = $2 AND o.user_id = $3
        FOR UPDATE OF so`,
      [orderItemId, orderId, userId],
    );
    const it = rows[0];
    if (!it) throw errors.notFound('Order item not found');
    if (it.is_swatch) throw new AppError(409, 'NOT_ELIGIBLE', 'Swatches can’t be returned.');
    if (it.status !== 'DELIVERED' && it.status !== 'RETURN_REQUESTED') throw new AppError(409, 'NOT_ELIGIBLE', 'Returns can be requested after delivery.');
    if (!it.delivered_at || Date.now() - new Date(it.delivered_at).getTime() > RETURN_WINDOW_DAYS * 86_400_000) {
      throw new AppError(409, 'NOT_ELIGIBLE', `Returns are accepted within ${RETURN_WINDOW_DAYS} days of delivery.`);
    }
    if (quantity > it.quantity - it.already + 1e-9) throw new AppError(400, 'VALIDATION_ERROR', `You can return up to ${it.quantity - it.already}.`);
    await db.query(`INSERT INTO returns (order_item_id, user_id, quantity, reason) VALUES ($1, $2, $3, $4)`, [orderItemId, userId, quantity, reason]);
    if (it.status !== 'RETURN_REQUESTED') await setSellerOrderStatus(db, [it.seller_order_id], 'RETURN_REQUESTED', userId, 'Return requested');
    await refreshOrderStatus(db, orderId);
    await notifySeller(db, it.seller_id, { type: 'RETURN_REQUESTED', title: `Return requested on ${it.order_number}`, body: reason.slice(0, 140), link: '/seller' });
  });
}

// ---------------------------------------------------------------------------- reads

export async function listOrders(userId: string, page: number, pageSize = 10): Promise<{ items: OrderSummary[]; total: number }> {
  const { rows } = await pool.query(
    `SELECT o.id, o.order_number, o.status, o.placed_at, o.grand_total::float8 AS grand_total, count(*) OVER()::int AS total,
            (SELECT count(*)::int FROM order_items oi JOIN seller_orders so ON so.id = oi.seller_order_id WHERE so.order_id = o.id) AS item_count,
            (SELECT count(*)::int FROM seller_orders so WHERE so.order_id = o.id) AS seller_count,
            (SELECT to_char(max(coalesce(sh.estimated_delivery, so.delivery_eta_to)), 'YYYY-MM-DD') FROM seller_orders so
               LEFT JOIN LATERAL (SELECT estimated_delivery FROM shipments WHERE seller_order_id = so.id ORDER BY created_at DESC LIMIT 1) sh ON true
              WHERE so.order_id = o.id AND so.status IN ('CONFIRMED','PROCESSING','SHIPPED')) AS arriving_by,
            (SELECT coalesce(array_agg(url), '{}') FROM (
               SELECT DISTINCT ON (oi.product_id) pi.url FROM order_items oi JOIN seller_orders so ON so.id = oi.seller_order_id
                 JOIN product_images pi ON pi.product_id = oi.product_id AND pi.is_primary
                WHERE so.order_id = o.id LIMIT 4) x) AS images
       FROM orders o WHERE o.user_id = $1
      ORDER BY o.placed_at DESC LIMIT $2 OFFSET $3`,
    [userId, pageSize, (page - 1) * pageSize],
  );
  return {
    total: rows[0]?.total ?? 0,
    items: rows.map((r) => ({
      id: r.id, orderNumber: r.order_number, status: r.status, placedAt: new Date(r.placed_at).toISOString(),
      grandTotal: r.grand_total, itemCount: r.item_count, images: r.images, sellerCount: r.seller_count, arrivingBy: r.arriving_by,
    })),
  };
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

/** userId = null: admin access (no ownership filter). */
export async function orderDetail(userId: string | null, orderId: string): Promise<OrderDetail> {
  const { rows } = await pool.query(
    `SELECT o.*, c.code AS coupon_code FROM orders o LEFT JOIN coupons c ON c.id = o.coupon_id WHERE o.id = $1 AND ($2::uuid IS NULL OR o.user_id = $2)`,
    [orderId, userId],
  );
  const o = rows[0];
  if (!o) throw errors.notFound('Order not found');

  const [sos, items, history, ships, pay, refunds, returns, reviewed] = await Promise.all([
    pool.query(
      `SELECT so.*, s.slug, s.business_name, s.display_location, s.gstin FROM seller_orders so JOIN sellers s ON s.id = so.seller_id
        WHERE so.order_id = $1 ORDER BY s.business_name`,
      [orderId],
    ),
    pool.query(
      `SELECT oi.*, p.slug AS product_slug,
              (SELECT url FROM product_images pi WHERE pi.product_id = oi.product_id ORDER BY (pi.variant_id = oi.variant_id) DESC NULLS LAST, pi.is_primary DESC, pi.sort_order LIMIT 1) AS image
         FROM order_items oi JOIN seller_orders so ON so.id = oi.seller_order_id LEFT JOIN products p ON p.id = oi.product_id
        WHERE so.order_id = $1 ORDER BY oi.product_name`,
      [orderId],
    ),
    pool.query(
      `SELECT h.* FROM order_status_history h JOIN seller_orders so ON so.id = h.seller_order_id WHERE so.order_id = $1 ORDER BY h.created_at, h.id`,
      [orderId],
    ),
    pool.query(`SELECT sh.* FROM shipments sh JOIN seller_orders so ON so.id = sh.seller_order_id WHERE so.order_id = $1 ORDER BY sh.created_at DESC`, [orderId]),
    pool.query(`SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1`, [orderId]),
    pool.query(`SELECT r.* FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = $1 ORDER BY r.created_at`, [orderId]),
    pool.query(`SELECT r.* FROM returns r JOIN order_items oi ON oi.id = r.order_item_id JOIN seller_orders so ON so.id = oi.seller_order_id WHERE so.order_id = $1 ORDER BY r.created_at`, [orderId]),
    pool.query(`SELECT order_item_id FROM reviews WHERE user_id = $1`, [o.user_id]),
  ]);
  const reviewedItems = new Set(reviewed.rows.map((r) => r.order_item_id));
  const deliveredAt = (soId: string) => history.rows.filter((h) => h.seller_order_id === soId && h.to_status === 'DELIVERED').at(-1)?.created_at as Date | undefined;
  const n = (v: unknown) => Number(v);

  const sellerOrders = sos.rows.map((so) => {
    const its = items.rows.filter((i) => i.seller_order_id === so.id);
    const delivered = deliveredAt(so.id);
    const inReturnWindow = Boolean(delivered && Date.now() - new Date(delivered).getTime() <= RETURN_WINDOW_DAYS * 86_400_000);
    const ship = ships.rows.find((s) => s.seller_order_id === so.id);
    const itemsTotal = its.reduce((s, i) => s + n(i.line_total), 0);
    return {
      id: so.id,
      status: so.status as OrderStatus,
      seller: { slug: so.slug, name: so.business_name, location: so.display_location, gstin: so.gstin },
      invoiceNumber: so.invoice_number,
      invoicedAt: iso(so.invoiced_at),
      subtotal: n(so.subtotal),
      taxTotal: n(so.tax_total),
      shipping: n(so.shipping_total),
      discount: n(so.discount_total),
      total: round2(itemsTotal + n(so.shipping_total) - n(so.discount_total)),
      items: its.map((i) => ({
        id: i.id, productId: i.product_id, productSlug: i.product_slug, productName: i.product_name, variantLabel: i.variant_label,
        sku: i.sku, image: i.image, isSwatch: i.is_swatch, priceUnit: i.price_unit, unitPrice: n(i.unit_price), quantity: n(i.quantity),
        taxRate: n(i.tax_rate), lineSubtotal: n(i.line_subtotal), lineTax: n(i.line_tax), lineTotal: n(i.line_total),
        canReview: Boolean(delivered) && !i.is_swatch && i.product_id !== null && !reviewedItems.has(i.id),
        canReturn: inReturnWindow && !i.is_swatch && ['DELIVERED', 'RETURN_REQUESTED'].includes(so.status),
      })),
      history: history.rows.filter((h) => h.seller_order_id === so.id).map((h) => ({ status: h.to_status, at: iso(h.created_at)!, note: h.note })),
      shipment: ship ? { carrier: ship.carrier, trackingNumber: ship.tracking_number, trackingUrl: ship.tracking_url, status: ship.status, estimatedDelivery: ship.estimated_delivery ? String(ship.estimated_delivery).slice(0, 10) : null } : null,
      deliveryEstimate: deliveryEstimateFor(so, ship),
      canCancel: CANCELLABLE.includes(so.status) && o.status !== 'PENDING',
    };
  });

  const itemsTotal = round2(n(o.subtotal) + n(o.tax_total));
  const p = pay.rows[0];
  return {
    id: o.id,
    orderNumber: o.order_number,
    status: o.status,
    placedAt: iso(o.placed_at)!,
    confirmedAt: iso(o.confirmed_at),
    cancelledAt: iso(o.cancelled_at),
    cancelReason: o.cancel_reason,
    reservationExpiresAt: iso(o.reservation_expires_at),
    shippingAddress: o.shipping_address,
    summary: { itemsTotal, taxIncluded: n(o.tax_total), subtotalExTax: n(o.subtotal), shipping: n(o.shipping_total), discount: n(o.discount_total), grandTotal: n(o.grand_total) },
    coupon: o.coupon_code,
    payment: p ? { status: p.status, method: p.method, provider: p.provider, paidAt: iso(p.verified_at) } : null,
    refunds: refunds.rows.map((r) => ({ amount: n(r.amount), status: r.status, reason: r.reason, createdAt: iso(r.created_at)! })),
    returns: returns.rows.map((r) => ({ id: r.id, orderItemId: r.order_item_id, quantity: n(r.quantity), status: r.status, reason: r.reason, createdAt: iso(r.created_at)! })),
    sellerOrders,
    canPay: o.status === 'PENDING' && new Date(o.reservation_expires_at).getTime() > Date.now(),
  };
}


const dateOnly = (v: unknown) => (v ? (v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}` : String(v).slice(0, 10)) : null);

/** Courier's date once shipped; otherwise the window promised at checkout. None once finished. */
function deliveryEstimateFor(so: { status: string; delivery_eta_from: unknown; delivery_eta_to: unknown }, ship?: { estimated_delivery: unknown }): { earliest: string; latest: string } | null {
  if (!['PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED'].includes(so.status)) return null;
  const courier = dateOnly(ship?.estimated_delivery);
  if (courier) return { earliest: courier, latest: courier };
  const from = dateOnly(so.delivery_eta_from);
  const to = dateOnly(so.delivery_eta_to);
  return from && to ? { earliest: from, latest: to } : null;
}
