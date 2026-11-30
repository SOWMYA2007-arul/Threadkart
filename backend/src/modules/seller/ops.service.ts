/** Seller operations: inventory, order fulfilment, returns and analytics. */
import type { OrderStatus, SellerAnalytics } from '@threadkart/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { AppError, errors } from '../../lib/errors.js';
import { actionEmail, sendMail } from '../../lib/mailer.js';
import { round2 } from '../../lib/pricing.js';
import { notify } from '../notifications/notify.js';
import { issueRefund, lockInventory, refreshOrderStatus, setSellerOrderStatus } from '../orders/orders.service.js';

// ---------------------------------------------------------------------------- inventory

export async function listInventory(sellerId: string, opts: { lowOnly?: boolean; q?: string }) {
  const { rows } = await pool.query(
    `SELECT v.id AS "variantId", v.sku, v.colour_name AS "colourName", v.size_label AS "sizeLabel", v.colour_hex AS "colourHex", v.is_active AS "isActive",
            p.id AS "productId", p.name AS "productName", p.status AS "productStatus", p.price_unit AS "priceUnit",
            i.quantity_on_hand::float8 AS "onHand", i.quantity_reserved::float8 AS reserved,
            (i.quantity_on_hand - i.quantity_reserved)::float8 AS available, i.low_stock_threshold::float8 AS threshold,
            (i.quantity_on_hand - i.quantity_reserved <= i.low_stock_threshold) AS "isLow"
       FROM product_variants v JOIN products p ON p.id = v.product_id JOIN inventory i ON i.variant_id = v.id
      WHERE p.seller_id = $1 AND p.status <> 'ARCHIVED'
        AND ($2::boolean IS NOT TRUE OR i.quantity_on_hand - i.quantity_reserved <= i.low_stock_threshold)
        AND ($3::text IS NULL OR p.name ILIKE '%' || $3 || '%' OR v.sku ILIKE '%' || $3 || '%')
      ORDER BY (i.quantity_on_hand - i.quantity_reserved <= i.low_stock_threshold) DESC, p.name, v.colour_name, v.size_label
      LIMIT 500`,
    [sellerId, opts.lowOnly ?? null, opts.q?.slice(0, 80) || null],
  );
  return rows;
}

export async function adjustStock(sellerId: string, userId: string, variantId: string, a: { change: number; reason: 'RESTOCK' | 'ADJUSTMENT'; note: string; lowStockThreshold?: number }) {
  return withTransaction(async (db) => {
    const { rows } = await db.query(
      `SELECT i.quantity_on_hand::float8 AS on_hand, i.quantity_reserved::float8 AS reserved FROM inventory i
         JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id
        WHERE i.variant_id = $1 AND p.seller_id = $2 FOR UPDATE OF i`,
      [variantId, sellerId],
    );
    const inv = rows[0];
    if (!inv) throw errors.notFound('Variant not found');
    if (a.reason === 'RESTOCK' && a.change < 0) throw new AppError(400, 'VALIDATION_ERROR', 'A restock must add stock. Use an adjustment to reduce it.');
    const next = round2(inv.on_hand + a.change);
    if (next < inv.reserved) {
      throw new AppError(409, 'CONFLICT', `Stock can’t go below ${inv.reserved}: that quantity is reserved for orders awaiting payment.`);
    }
    await db.query('UPDATE inventory SET quantity_on_hand = $2, low_stock_threshold = coalesce($3, low_stock_threshold) WHERE variant_id = $1', [variantId, next, a.lowStockThreshold ?? null]);
    await db.query(
      `INSERT INTO stock_movements (variant_id, movement_type, quantity, reference_type, note, created_by) VALUES ($1, $2, $3, 'MANUAL', $4, $5)`,
      [variantId, a.reason, a.change, a.note, userId],
    );
    return { onHand: next, reserved: inv.reserved, available: round2(next - inv.reserved) };
  });
}

export async function stockMovements(sellerId: string, variantId: string) {
  // Another seller's variant is "not found", like every other seller route (not an empty list).
  const owned = await pool.query('SELECT 1 FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1 AND p.seller_id = $2', [variantId, sellerId]);
  if (!owned.rowCount) throw errors.notFound('Variant not found');
  const { rows } = await pool.query(
    `SELECT m.id, m.movement_type AS type, m.quantity::float8 AS quantity, m.reference_type AS "referenceType", m.note, m.created_at AS "createdAt"
       FROM stock_movements m JOIN product_variants v ON v.id = m.variant_id JOIN products p ON p.id = v.product_id
      WHERE m.variant_id = $1 AND p.seller_id = $2 ORDER BY m.created_at DESC, m.id DESC LIMIT 50`,
    [variantId, sellerId],
  );
  return rows;
}

// ---------------------------------------------------------------------------- orders

export async function listSellerOrders(sellerId: string, status: string | undefined, page: number) {
  const { rows } = await pool.query(
    `SELECT so.id, so.status, so.created_at AS "createdAt", o.order_number AS "orderNumber", o.placed_at AS "placedAt",
            split_part(o.shipping_address->>'recipientName', ' ', 1) AS "customerFirstName", o.shipping_address->>'city' AS city,
            (SELECT count(*)::int FROM order_items WHERE seller_order_id = so.id) AS "itemCount",
            (SELECT coalesce(sum(line_total), 0)::float8 FROM order_items WHERE seller_order_id = so.id) + so.shipping_total::float8 AS total,
            (SELECT count(*)::int FROM returns r JOIN order_items oi ON oi.id = r.order_item_id WHERE oi.seller_order_id = so.id AND r.status IN ('REQUESTED','APPROVED')) AS "openReturns",
            count(*) OVER()::int AS "totalCount"
       FROM seller_orders so JOIN orders o ON o.id = so.order_id
      WHERE so.seller_id = $1 AND so.status <> 'PENDING' AND ($2::order_status IS NULL OR so.status = $2::order_status)
      ORDER BY CASE so.status WHEN 'CONFIRMED' THEN 0 WHEN 'RETURN_REQUESTED' THEN 1 WHEN 'PROCESSING' THEN 2 ELSE 3 END, o.placed_at DESC
      LIMIT 20 OFFSET $3`,
    [sellerId, status ?? null, (page - 1) * 20],
  );
  const total = rows[0]?.totalCount ?? 0;
  return { items: rows.map(({ totalCount: _t, ...r }) => r), total, page, pageCount: Math.max(1, Math.ceil(total / 20)) };
}

export async function sellerOrderDetail(sellerId: string, sellerOrderId: string) {
  const { rows } = await pool.query(
    `SELECT so.*, o.order_number, o.placed_at, o.shipping_address FROM seller_orders so JOIN orders o ON o.id = so.order_id
      WHERE so.id = $1 AND so.seller_id = $2 AND so.status <> 'PENDING'`,
    [sellerOrderId, sellerId],
  );
  const so = rows[0];
  if (!so) throw errors.notFound('Order not found');
  const [items, history, shipment, returns] = await Promise.all([
    pool.query(
      `SELECT oi.id, oi.product_id AS "productId", oi.product_name AS "productName", oi.variant_label AS "variantLabel", oi.sku, oi.is_swatch AS "isSwatch",
              oi.price_unit AS "priceUnit", oi.unit_price::float8 AS "unitPrice", oi.quantity::float8 AS quantity, oi.line_total::float8 AS "lineTotal",
              (SELECT url FROM product_images WHERE product_id = oi.product_id ORDER BY (variant_id = oi.variant_id) DESC NULLS LAST, is_primary DESC, sort_order LIMIT 1) AS image
         FROM order_items oi WHERE oi.seller_order_id = $1 ORDER BY oi.product_name`,
      [sellerOrderId],
    ),
    pool.query(`SELECT to_status AS status, created_at AS at, note FROM order_status_history WHERE seller_order_id = $1 ORDER BY created_at, id`, [sellerOrderId]),
    pool.query(`SELECT carrier, tracking_number AS "trackingNumber", tracking_url AS "trackingUrl", status, estimated_delivery AS "estimatedDelivery", shipped_at AS "shippedAt", delivered_at AS "deliveredAt" FROM shipments WHERE seller_order_id = $1 ORDER BY created_at DESC LIMIT 1`, [sellerOrderId]),
    pool.query(
      `SELECT r.id, r.order_item_id AS "orderItemId", r.quantity::float8 AS quantity, r.reason, r.status, r.seller_note AS "sellerNote", r.refund_amount::float8 AS "refundAmount", r.created_at AS "createdAt"
         FROM returns r JOIN order_items oi ON oi.id = r.order_item_id WHERE oi.seller_order_id = $1 ORDER BY r.created_at`,
      [sellerOrderId],
    ),
  ]);
  return {
    id: so.id, status: so.status as OrderStatus, orderNumber: so.order_number, placedAt: so.placed_at, invoiceNumber: so.invoice_number,
    shippingAddress: so.shipping_address, subtotal: Number(so.subtotal), taxTotal: Number(so.tax_total), shipping: Number(so.shipping_total),
    items: items.rows, history: history.rows, shipment: shipment.rows[0] ?? null, returns: returns.rows,
    nextActions: NEXT[so.status as OrderStatus] ?? [],
  };
}

/** Allowed seller transitions. */
const NEXT: Partial<Record<OrderStatus, OrderStatus[]>> = {
  CONFIRMED: ['PROCESSING', 'SHIPPED'],
  PROCESSING: ['SHIPPED'],
  SHIPPED: ['DELIVERED'],
};

export async function updateSellerOrderStatus(
  sellerId: string,
  userId: string,
  sellerOrderId: string,
  u: { status: 'PROCESSING' | 'SHIPPED' | 'DELIVERED'; carrier?: string; trackingNumber?: string; trackingUrl?: string; estimatedDelivery?: string; note?: string },
) {
  let email: (() => Promise<void>) | null = null;
  await withTransaction(async (db) => {
    const { rows } = await db.query(
      `SELECT so.id, so.status, so.order_id, o.order_number, o.user_id, u.email, u.full_name, s.business_name
         FROM seller_orders so JOIN orders o ON o.id = so.order_id JOIN users u ON u.id = o.user_id JOIN sellers s ON s.id = so.seller_id
        WHERE so.id = $1 AND so.seller_id = $2 FOR UPDATE OF so`,
      [sellerOrderId, sellerId],
    );
    const so = rows[0];
    if (!so) throw errors.notFound('Order not found');
    if (!(NEXT[so.status as OrderStatus] ?? []).includes(u.status)) {
      throw new AppError(409, 'CONFLICT', `An order that is ${String(so.status).toLowerCase().replace('_', ' ')} can’t be marked ${u.status.toLowerCase()}.`);
    }
    if (u.status === 'SHIPPED') {
      await db.query(
        `INSERT INTO shipments (seller_order_id, carrier, tracking_number, tracking_url, status, shipped_at, estimated_delivery)
         VALUES ($1, $2, $3, $4, 'IN_TRANSIT', now(), $5)`,
        [sellerOrderId, u.carrier, u.trackingNumber, u.trackingUrl ?? null, u.estimatedDelivery ?? null],
      );
    }
    if (u.status === 'DELIVERED') {
      await db.query(`UPDATE shipments SET status = 'DELIVERED', delivered_at = now() WHERE seller_order_id = $1 AND delivered_at IS NULL`, [sellerOrderId]);
    }
    await setSellerOrderStatus(db, [sellerOrderId], u.status, userId, u.note ?? (u.status === 'SHIPPED' ? `${u.carrier} ${u.trackingNumber}` : undefined));
    await refreshOrderStatus(db, so.order_id);

    const text = {
      PROCESSING: { title: `${so.order_number}: being prepared`, body: `${so.business_name} is preparing your fabric.` },
      SHIPPED: { title: `${so.order_number}: shipped`, body: `${so.business_name} shipped your parcel via ${u.carrier} (${u.trackingNumber}).` },
      DELIVERED: { title: `${so.order_number}: delivered`, body: 'Your parcel was delivered. How was the fabric? You can now leave a review.' },
    }[u.status];
    await notify(db, { userId: so.user_id, type: `ORDER_${u.status}`, ...text, link: `/account/orders/${so.order_id}` });
    if (u.status !== 'PROCESSING') {
      email = () =>
        sendMail(actionEmail({
          to: so.email, subject: text.title, greeting: `Hi ${so.full_name},`, body: text.body,
          cta: 'Track your order', url: `${env.appBaseUrl}/account/orders/${so.order_id}`, footer: 'Thank you for shopping with ThreadKart.',
        }));
    }
  });
  if (email) await (email as () => Promise<void>)().catch((err) => logger.error({ err }, 'shipping email failed'));
}

// ---------------------------------------------------------------------------- returns

/**
 * REQUESTED --approve--> APPROVED --receive--> REFUNDED (stock back on the shelf, refund issued)
 * REQUESTED --reject---> REJECTED
 * When no return on the seller order is still open, the seller order becomes RETURNED
 * (only if every item came back in full) or goes back to DELIVERED.
 */
export async function decideReturn(sellerId: string, userId: string, returnId: string, decision: 'APPROVE' | 'REJECT' | 'RECEIVE', note?: string) {
  let refundId: string | null = null;
  await withTransaction(async (db) => {
    const { rows } = await db.query(
      `SELECT r.id, r.status, r.quantity::float8 AS quantity, oi.id AS item_id, oi.variant_id, oi.product_name,
              oi.line_total::float8 AS line_total, oi.quantity::float8 AS item_qty, oi.is_swatch,
              so.id AS seller_order_id, so.order_id, o.order_number, o.user_id
         FROM returns r JOIN order_items oi ON oi.id = r.order_item_id JOIN seller_orders so ON so.id = oi.seller_order_id JOIN orders o ON o.id = so.order_id
        WHERE r.id = $1 AND so.seller_id = $2 FOR UPDATE OF r, so`,
      [returnId, sellerId],
    );
    const r = rows[0];
    if (!r) throw errors.notFound('Return not found');
    const allowed = { APPROVE: ['REQUESTED'], REJECT: ['REQUESTED'], RECEIVE: ['APPROVED'] }[decision];
    if (!allowed.includes(r.status)) throw new AppError(409, 'CONFLICT', `This return is ${String(r.status).toLowerCase()}.`);

    if (decision === 'APPROVE') {
      await db.query(`UPDATE returns SET status = 'APPROVED', seller_note = $2 WHERE id = $1`, [returnId, note ?? null]);
      await notify(db, { userId: r.user_id, type: 'RETURN_APPROVED', title: `Return approved for ${r.order_number}`, body: note ?? 'Please send the fabric back to the seller. You’ll be refunded once it arrives.', link: `/account/orders/${r.order_id}` });
      return;
    }
    if (decision === 'REJECT') {
      await db.query(`UPDATE returns SET status = 'REJECTED', seller_note = $2, resolved_at = now() WHERE id = $1`, [returnId, note]);
      await notify(db, { userId: r.user_id, type: 'RETURN_REJECTED', title: `Return not accepted for ${r.order_number}`, body: note, link: `/account/orders/${r.order_id}` });
    } else {
      // Received back: restock and refund the proportional line amount.
      const amount = round2((r.line_total / r.item_qty) * r.quantity);
      if (r.variant_id && !r.is_swatch) {
        await lockInventory(db, [r.variant_id]);
        await db.query('UPDATE inventory SET quantity_on_hand = quantity_on_hand + $2 WHERE variant_id = $1', [r.variant_id, r.quantity]);
        await db.query(
          `INSERT INTO stock_movements (variant_id, movement_type, quantity, reference_type, reference_id, note, created_by) VALUES ($1, 'RETURN', $2, 'RETURN', $3, 'Customer return received', $4)`,
          [r.variant_id, r.quantity, returnId, userId],
        );
      }
      const { rows: pay } = await db.query<{ id: string }>(`SELECT id FROM payments WHERE order_id = $1 AND status IN ('CAPTURED','PARTIALLY_REFUNDED')`, [r.order_id]);
      if (pay[0] && amount > 0) {
        const { rows: rf } = await db.query<{ id: string }>(
          `INSERT INTO refunds (payment_id, return_id, seller_order_id, amount, reason) VALUES ($1, $2, $3, $4, 'RETURN') RETURNING id`,
          [pay[0].id, returnId, r.seller_order_id, amount],
        );
        refundId = rf[0]!.id;
      }
      await db.query(`UPDATE returns SET status = 'REFUNDED', refund_amount = $2, resolved_at = now(), seller_note = coalesce($3, seller_note) WHERE id = $1`, [returnId, amount, note ?? null]);
      await notify(db, { userId: r.user_id, type: 'REFUND_INITIATED', title: `Refund of ₹${amount.toLocaleString('en-IN')} for ${r.order_number}`, body: `We received ${r.product_name}. Refunds usually arrive in 5–7 working days.`, link: `/account/orders/${r.order_id}` });
    }

    const { rows: open } = await db.query<{ open: number; all_back: boolean }>(
      `SELECT (SELECT count(*)::int FROM returns r JOIN order_items oi ON oi.id = r.order_item_id
                WHERE oi.seller_order_id = $1 AND r.status IN ('REQUESTED','APPROVED')) AS open,
              bool_and(coalesce(back.qty, 0) >= oi.quantity) AS all_back
         FROM order_items oi
         LEFT JOIN (SELECT order_item_id, sum(quantity) AS qty FROM returns WHERE status = 'REFUNDED' GROUP BY order_item_id) back ON back.order_item_id = oi.id
        WHERE oi.seller_order_id = $1`,
      [r.seller_order_id],
    );
    if (open[0]!.open === 0) {
      // RETURNED only when everything came back; a partial return leaves the shipment DELIVERED (the refund shows on the order).
      await setSellerOrderStatus(db, [r.seller_order_id], open[0]!.all_back ? 'RETURNED' : 'DELIVERED', userId, 'Return resolved');
      await refreshOrderStatus(db, r.order_id);
    }
  });
  if (refundId) await issueRefund(refundId);
}

// ---------------------------------------------------------------------------- analytics

/** Revenue = goods value of paid seller orders (excludes PENDING and CANCELLED), net of refunds shown separately. */
export async function sellerAnalytics(sellerId: string, days: number): Promise<SellerAnalytics> {
  const from = new Date(Date.now() - days * 86_400_000);
  const PAID = `so.status NOT IN ('PENDING','CANCELLED')`;
  const [totals, daily, top, byStatus, low, pending, refunds] = await Promise.all([
    pool.query(
      `SELECT coalesce(sum(oi.line_total), 0)::float8 AS revenue, count(DISTINCT so.id)::int AS orders, coalesce(sum(oi.quantity) FILTER (WHERE NOT oi.is_swatch), 0)::float8 AS units
         FROM seller_orders so JOIN order_items oi ON oi.seller_order_id = so.id WHERE so.seller_id = $1 AND so.created_at >= $2 AND ${PAID}`,
      [sellerId, from],
    ),
    pool.query(
      `SELECT d::date::text AS date, coalesce(sum(oi.line_total), 0)::float8 AS revenue, count(DISTINCT so.id)::int AS orders
         FROM generate_series(date_trunc('day', $2::timestamptz), date_trunc('day', now()), interval '1 day') d
         LEFT JOIN seller_orders so ON so.seller_id = $1 AND date_trunc('day', so.created_at) = d AND ${PAID}
         LEFT JOIN order_items oi ON oi.seller_order_id = so.id
        GROUP BY d ORDER BY d`,
      [sellerId, from],
    ),
    pool.query(
      `SELECT oi.product_id AS "productId", max(oi.product_name) AS name, sum(oi.line_total)::float8 AS revenue, sum(oi.quantity)::float8 AS quantity
         FROM seller_orders so JOIN order_items oi ON oi.seller_order_id = so.id
        WHERE so.seller_id = $1 AND so.created_at >= $2 AND ${PAID} AND oi.product_id IS NOT NULL
        GROUP BY oi.product_id ORDER BY revenue DESC LIMIT 5`,
      [sellerId, from],
    ),
    pool.query(`SELECT status, count(*)::int AS n FROM seller_orders WHERE seller_id = $1 AND created_at >= $2 AND status <> 'PENDING' GROUP BY status`, [sellerId, from]),
    pool.query(
      `SELECT count(*)::int AS n FROM inventory i JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id
        WHERE p.seller_id = $1 AND p.status = 'ACTIVE' AND v.is_active AND i.quantity_on_hand - i.quantity_reserved <= i.low_stock_threshold`,
      [sellerId],
    ),
    pool.query(
      `SELECT count(*) FILTER (WHERE so.status = 'CONFIRMED')::int AS to_prepare, count(*) FILTER (WHERE so.status = 'PROCESSING')::int AS to_ship,
              (SELECT count(*)::int FROM returns r JOIN order_items oi ON oi.id = r.order_item_id JOIN seller_orders s2 ON s2.id = oi.seller_order_id WHERE s2.seller_id = $1 AND r.status IN ('REQUESTED','APPROVED')) AS returns
         FROM seller_orders so WHERE so.seller_id = $1`,
      [sellerId],
    ),
    pool.query(
      `SELECT coalesce(sum(rf.amount), 0)::float8 AS amount FROM refunds rf JOIN seller_orders so ON so.id = rf.seller_order_id
        WHERE so.seller_id = $1 AND rf.created_at >= $2 AND rf.status <> 'FAILED'`,
      [sellerId, from],
    ),
  ]);
  const t = totals.rows[0];
  const statusMap = Object.fromEntries(byStatus.rows.map((r) => [r.status, r.n]));
  return {
    range: { from: from.toISOString(), to: new Date().toISOString() },
    totals: { revenue: t.revenue, orders: t.orders, units: t.units, averageOrderValue: t.orders ? round2(t.revenue / t.orders) : 0, cancelled: statusMap.CANCELLED ?? 0, refunds: refunds.rows[0].amount },
    daily: daily.rows,
    topProducts: top.rows,
    byStatus: statusMap,
    lowStock: low.rows[0].n,
    pendingActions: { toPrepare: pending.rows[0].to_prepare, toShip: pending.rows[0].to_ship, returns: pending.rows[0].returns },
  };
}
