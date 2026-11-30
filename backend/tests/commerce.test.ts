import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CartView, CheckoutResponse, OrderDetail } from '@threadkart/shared';
import { pool } from '../src/db/pool.js';
import { hmacHex } from '../src/lib/crypto.js';
import { expirePendingOrders } from '../src/modules/orders/orders.service.js';
import { MockProvider } from '../src/modules/payments/provider.js';
import { seed } from '../scripts/seed.js';
import { app, registerCustomer, type Session } from './helpers.js';

// ------------------------------------------------------------------ helpers

const api = (s: Session) => ({
  get: (p: string) => request(app).get(`/api/v1${p}`).set('Authorization', `Bearer ${s.accessToken}`),
  post: (p: string, body?: object) => request(app).post(`/api/v1${p}`).set('Authorization', `Bearer ${s.accessToken}`).send(body ?? {}),
  patch: (p: string, body: object) => request(app).patch(`/api/v1${p}`).set('Authorization', `Bearer ${s.accessToken}`).send(body),
  del: (p: string) => request(app).delete(`/api/v1${p}`).set('Authorization', `Bearer ${s.accessToken}`),
});

async function shopper(email = `buyer-${randomUUID().slice(0, 8)}@example.com`) {
  const s = await registerCustomer(email);
  await pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [s.userId]);
  const a = await api(s).post('/users/me/addresses', {
    recipientName: 'Asha Patel', phone: '9876543210', line1: '12 MG Road', city: 'Surat', state: 'Gujarat', postalCode: '395003',
  });
  return { s, c: api(s), addressId: a.body.address.id as string };
}

interface PreppedVariant { variantId: string; productId: string; price: number; sellerId: string }

/** Takes a metre-sold retail variant (optionally from a given seller) and puts it in a known state. */
async function prepVariant(opts: { stock: number; tiers?: [number, number][]; swatch?: number | null; seller?: string; skip?: string[] }): Promise<PreppedVariant> {
  const { rows } = await pool.query(
    `SELECT v.id, v.product_id, v.base_price::float8 AS price, p.seller_id FROM product_variants v
       JOIN products p ON p.id = v.product_id JOIN sellers s ON s.id = p.seller_id
      WHERE p.price_unit = 'METRE' AND p.is_retail_enabled AND p.status = 'ACTIVE' AND v.is_active
        AND ($1::text IS NULL OR s.slug = $1) AND NOT (v.id = ANY($2::uuid[]))
      ORDER BY v.sku LIMIT 1`,
    [opts.seller ?? null, opts.skip ?? []],
  );
  const v = rows[0];
  await pool.query(`UPDATE product_variants SET moq = 1, qty_step = 0.5, swatch_price = $2 WHERE id = $1`, [v.id, opts.swatch === undefined ? 50 : opts.swatch]);
  await pool.query(`UPDATE inventory SET quantity_on_hand = $2, quantity_reserved = 0 WHERE variant_id = $1`, [v.id, opts.stock]);
  await pool.query(`DELETE FROM price_tiers WHERE variant_id = $1`, [v.id]);
  for (const [q, p] of opts.tiers ?? []) await pool.query(`INSERT INTO price_tiers (variant_id, min_quantity, unit_price) VALUES ($1, $2, $3)`, [v.id, q, p]);
  return { variantId: v.id, productId: v.product_id, price: v.price, sellerId: v.seller_id };
}

const stock = async (variantId: string) =>
  (await pool.query(`SELECT quantity_on_hand::float8 AS on_hand, quantity_reserved::float8 AS reserved FROM inventory WHERE variant_id = $1`, [variantId])).rows[0];

const key = () => randomUUID().replace(/-/g, '');

async function placeOrder(c: ReturnType<typeof api>, addressId: string, couponCode?: string) {
  const res = await c.post('/checkout', { addressId, couponCode, idempotencyKey: key() });
  if (res.status !== 201) throw new Error(`checkout failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as CheckoutResponse;
}

async function payWithMock(c: ReturnType<typeof api>, order: CheckoutResponse) {
  const sim = await c.post('/payments/mock/checkout', { orderId: order.orderId, outcome: 'success' });
  return c.post('/payments/verify', {
    orderId: order.orderId,
    razorpayOrderId: sim.body.razorpay_order_id,
    razorpayPaymentId: sim.body.razorpay_payment_id,
    razorpaySignature: sim.body.razorpay_signature,
  });
}

function signedWebhook(body: object, eventId: string = randomUUID()) {
  const raw = JSON.stringify(body);
  return request(app)
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Event-Id', eventId)
    .set('X-Razorpay-Signature', hmacHex(MockProvider.WEBHOOK_SECRET, raw))
    .send(raw);
}

const paymentRow = async (orderId: string) => (await pool.query(`SELECT * FROM payments WHERE order_id = $1`, [orderId])).rows[0];
const markDelivered = async (orderId: string) => {
  await pool.query(
    `INSERT INTO order_status_history (seller_order_id, from_status, to_status, note) SELECT id, status, 'DELIVERED', 'test' FROM seller_orders WHERE order_id = $1`,
    [orderId],
  );
  await pool.query(`UPDATE seller_orders SET status = 'DELIVERED' WHERE order_id = $1`, [orderId]);
  await pool.query(`UPDATE orders SET status = 'DELIVERED' WHERE id = $1`, [orderId]);
};

beforeEach(async () => {
  await seed({ syntheticEvents: false });
});

// ------------------------------------------------------------------ tests

describe('addresses', () => {
  it('validates, defaults the first address and keeps one default', async () => {
    const { c } = await shopper();
    expect((await c.post('/users/me/addresses', { recipientName: 'X Y', phone: '123', line1: 'abc', city: 'Pune', state: 'Mars', postalCode: '012345' })).status).toBe(400);
    const second = await c.post('/users/me/addresses', { recipientName: 'Office', phone: '9123456780', line1: 'Ring Road 4', city: 'Surat', state: 'Gujarat', postalCode: '395002', isDefault: true });
    expect(second.status).toBe(201);
    const list = (await c.get('/users/me/addresses')).body.addresses;
    expect(list.filter((a: { isDefault: boolean }) => a.isDefault)).toHaveLength(1);
    expect(list[0].recipientName).toBe('Office');
    const other = await shopper();
    expect((await other.c.del(`/users/me/addresses/${list[0].id}`)).status).toBe(404); // not theirs
  });
});

describe('cart', () => {
  it('requires a customer account', async () => {
    expect((await request(app).get('/api/v1/cart')).status).toBe(401);
  });

  it('validates MOQ, step and stock, merges quantities and applies tier prices', async () => {
    const v = await prepVariant({ stock: 40, tiers: [[25, 90]] });
    const { c } = await shopper();
    expect((await c.post('/cart/items', { variantId: v.variantId, quantity: 1.3 })).status).toBe(400);
    expect((await c.post('/cart/items', { variantId: v.variantId, quantity: 41 })).body.error.code).toBe('OUT_OF_STOCK');
    await c.post('/cart/items', { variantId: v.variantId, quantity: 20 }).expect(201);
    const cart = (await c.post('/cart/items', { variantId: v.variantId, quantity: 5 })).body as CartView;
    expect(cart.lines[0]).toMatchObject({ quantity: 25, unitPrice: 90, lineTotal: 2250 });

    const smaller = (await c.patch(`/cart/items/${cart.lines[0]!.id}`, { quantity: 10 })).body as CartView;
    expect(smaller.lines[0]!.unitPrice).toBe(v.price);
    expect(smaller.lines[0]!.nextTier).toEqual({ minQuantity: 25, unitPrice: 90 });
  });

  it('handles swatches: flat price, quantity 1, no duplicates, max five, only where offered', async () => {
    const { c } = await shopper();
    const noSwatch = await prepVariant({ stock: 10, swatch: null });
    expect((await c.post('/cart/items', { variantId: noSwatch.variantId, swatch: true })).status).toBe(409);

    const ids: string[] = [noSwatch.variantId];
    for (let i = 0; i < 5; i++) {
      const v = await prepVariant({ stock: 10, swatch: 45, skip: ids });
      ids.push(v.variantId);
      await c.post('/cart/items', { variantId: v.variantId, swatch: true }).expect(201);
    }
    const again = (await c.post('/cart/items', { variantId: ids[1], swatch: true })).body as CartView;
    expect(again.lines).toHaveLength(5);
    expect(again.lines.every((l) => l.quantity === 1 && l.unitPrice === 45 && l.isSwatch)).toBe(true);
    const sixth = await prepVariant({ stock: 10, swatch: 45, skip: ids });
    expect((await c.post('/cart/items', { variantId: sixth.variantId, swatch: true })).status).toBe(409);
  });

  it('computes per-seller shipping, flags problems and applies coupons', async () => {
    const a = await prepVariant({ stock: 50, seller: 'noyyal', swatch: 40 });
    const b = await prepVariant({ stock: 50, seller: 'sanganer', swatch: 40 });
    const { c } = await shopper();
    await c.post('/cart/items', { variantId: a.variantId, swatch: true });
    await c.post('/cart/items', { variantId: b.variantId, quantity: Math.ceil(1000 / b.price) });
    let cart = (await c.get('/cart')).body as CartView;
    const shipping = Object.fromEntries(cart.groups.map((g) => [g.seller.slug, g.shipping]));
    expect(shipping).toEqual({ noyyal: 40, sanganer: 0 }); // swatch-only parcel; free over ₹999

    const total = cart.summary.itemsTotal;
    cart = (await c.get('/cart?coupon=welcome10')).body as CartView;
    expect(cart.summary.discount).toBe(Math.min(200, Math.round(total * 10) / 100));
    expect(cart.summary.grandTotal).toBeCloseTo(cart.summary.itemsTotal + cart.summary.shipping - cart.summary.discount, 2);
    expect((await c.get('/cart?coupon=NOPE')).body.couponError).toMatch(/not valid/);

    await pool.query(`UPDATE inventory SET quantity_on_hand = 1 WHERE variant_id = $1`, [b.variantId]);
    cart = (await c.get('/cart')).body as CartView;
    expect(cart.canCheckout).toBe(false);
    expect(cart.lines.find((l) => l.variantId === b.variantId)!.issue?.code).toBe('INSUFFICIENT_STOCK');
  });
});

describe('checkout and payment', () => {
  it('requires a verified email', async () => {
    const s = await registerCustomer('unverified@example.com');
    const res = await api(s).post('/checkout', { addressId: randomUUID(), idempotencyKey: key() });
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('reserves stock, is idempotent, and confirms only after a verified captured payment', async () => {
    const v = await prepVariant({ stock: 30 });
    const { s, c, addressId } = await shopper();
    await c.post('/cart/items', { variantId: v.variantId, quantity: 4 });

    const idem = key();
    const first = await c.post('/checkout', { addressId, idempotencyKey: idem });
    expect(first.status).toBe(201);
    const order = first.body as CheckoutResponse;
    const again = await c.post('/checkout', { addressId, idempotencyKey: idem });
    expect(again.body.orderId).toBe(order.orderId);
    expect(await stock(v.variantId)).toEqual({ on_hand: 30, reserved: 4 }); // reserved once, not twice
    expect(order.payment.amountPaise).toBe(Math.round(order.grandTotal * 100));

    const paid = await payWithMock(c, order);
    expect(paid.body).toMatchObject({ status: 'CONFIRMED', orderId: order.orderId });
    expect(await stock(v.variantId)).toEqual({ on_hand: 26, reserved: 0 });

    const detail = (await c.get(`/orders/${order.orderId}`)).body.order as OrderDetail;
    expect(detail.status).toBe('CONFIRMED');
    expect(detail.payment).toMatchObject({ status: 'CAPTURED', method: 'upi' });
    expect(detail.sellerOrders[0]!.invoiceNumber).toMatch(/^INV-\d{4}-\d{6}$/);
    expect((await c.get('/cart')).body.lines).toHaveLength(0);

    // a delivery window is promised at checkout: seller's city -> the delivery address, never on a Sunday
    const eta = detail.sellerOrders[0]!.deliveryEstimate!;
    expect(eta.earliest <= eta.latest).toBe(true);
    const today = new Date().toISOString().slice(0, 10);
    expect(eta.earliest > today).toBe(true);
    for (const d of [eta.earliest, eta.latest]) expect(new Date(`${d}T12:00:00`).getDay()).not.toBe(0);
    expect((await c.get('/orders')).body.items[0].arrivingBy).toBe(eta.latest);
    const confirmed = await pool.query(`SELECT body FROM notifications WHERE user_id = $1 AND type = 'ORDER_CONFIRMED'`, [s.userId]);
    expect(confirmed.rows[0].body).toMatch(/should arrive by/);

    const notes = await pool.query(`SELECT n.type, n.user_id = $1 AS mine FROM notifications n ORDER BY id`, [s.userId]);
    expect(notes.rows.map((n) => n.type)).toEqual(expect.arrayContaining(['NEW_ORDER', 'ORDER_CONFIRMED']));
    const purchases = await pool.query(`SELECT count(*)::int AS n FROM product_events WHERE event_type = 'PURCHASE'`);
    expect(purchases.rows[0].n).toBe(1);

    // Replaying the callback does nothing (no double stock deduction).
    const sim = await paymentRow(order.orderId);
    const replay = await c.post('/payments/verify', {
      orderId: order.orderId, razorpayOrderId: sim.provider_order_id, razorpayPaymentId: sim.provider_payment_id,
      razorpaySignature: hmacHex(MockProvider.KEY_SECRET, `${sim.provider_order_id}|${sim.provider_payment_id}`),
    });
    expect(replay.body.status).toBe('ALREADY_CONFIRMED');
    expect(await stock(v.variantId)).toEqual({ on_hand: 26, reserved: 0 });
  });

  it('the assistant answers "when will my order arrive?" from the customer’s own orders', async () => {
    const v = await prepVariant({ stock: 10 });
    const { c } = await shopper();
    await c.post('/cart/items', { variantId: v.variantId, quantity: 1 });
    const order = (await c.post('/checkout', { addressId: (await c.get('/users/me/addresses')).body.addresses[0].id, idempotencyKey: key() })).body as CheckoutResponse;
    await payWithMock(c, order);
    const detail = (await c.get(`/orders/${order.orderId}`)).body.order as OrderDetail;

    const r = (await c.post('/assistant/chat', { message: 'When will my order arrive?' })).body;
    expect(r.intent).toBe('support');
    expect(r.text).toContain(detail.orderNumber);
    expect(r.text).toMatch(/Expected/);
    expect(r.actions[0]).toEqual({ label: `Open ${detail.orderNumber}`, to: `/account/orders/${order.orderId}` });

    // someone else's order number is never found
    const other = await shopper();
    const theirs = (await other.c.post('/assistant/chat', { message: `status of ${detail.orderNumber}` })).body;
    expect(theirs.text).not.toContain('placed');
    expect(theirs.text).toMatch(/couldn't find/);

    // signed out: asked to sign in, nothing looked up
    const anon = (await request(app).post('/api/v1/assistant/chat').send({ message: 'where is my order?' })).body;
    expect(anon.intent).toBe('support');
    expect(anon.actions).toEqual([{ label: 'Sign in', to: '/login?next=/assistant' }]);
  });

  it('rejects tampered signatures and signatures from a different order', async () => {
    const v = await prepVariant({ stock: 30 });
    const { c, addressId } = await shopper();
    await c.post('/cart/items', { variantId: v.variantId, quantity: 1 });
    const cheap = await placeOrder(c, addressId);
    const sim = await c.post('/payments/mock/checkout', { orderId: cheap.orderId, outcome: 'success' });

    const tampered = await c.post('/payments/verify', {
      orderId: cheap.orderId, razorpayOrderId: sim.body.razorpay_order_id, razorpayPaymentId: sim.body.razorpay_payment_id,
      razorpaySignature: sim.body.razorpay_signature.replace(/.$/, (ch: string) => (ch === 'a' ? 'b' : 'a')),
    });
    expect(tampered.body.error.code).toBe('PAYMENT_INVALID');

    // Reuse a genuine signature from order A to "pay" for order B.
    await c.post('/cart/items', { variantId: v.variantId, quantity: 10 });
    const expensive = await placeOrder(c, addressId);
    const replayed = await c.post('/payments/verify', {
      orderId: expensive.orderId, razorpayOrderId: sim.body.razorpay_order_id, razorpayPaymentId: sim.body.razorpay_payment_id, razorpaySignature: sim.body.razorpay_signature,
    });
    expect(replayed.body.error.code).toBe('PAYMENT_INVALID');
    expect((await c.get(`/orders/${expensive.orderId}`)).body.order.status).toBe('PENDING');
    const audits = await pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'PAYMENT_SIGNATURE_INVALID'`);
    expect(audits.rows[0].n).toBe(2);
  });

  it('keeps the order payable after a failed attempt and accepts a retry', async () => {
    const v = await prepVariant({ stock: 30 });
    const { c, addressId } = await shopper();
    await c.post('/cart/items', { variantId: v.variantId, quantity: 2 });
    const order = await placeOrder(c, addressId);
    const fail = await c.post('/payments/mock/checkout', { orderId: order.orderId, outcome: 'failure' });
    await c.post('/payments/failed', { orderId: order.orderId, reason: fail.body.error.description }).expect(200);
    expect((await paymentRow(order.orderId)).status).toBe('FAILED');
    expect((await c.get(`/orders/${order.orderId}`)).body.order.canPay).toBe(true);
    await c.get(`/orders/${order.orderId}/payment`).expect(200);
    expect((await payWithMock(c, order)).body.status).toBe('CONFIRMED');
  });

  it('confirms from a signed webhook, ignores duplicates and rejects forgeries', async () => {
    const v = await prepVariant({ stock: 30 });
    const { c, addressId } = await shopper();
    await c.post('/cart/items', { variantId: v.variantId, quantity: 3 });
    const order = await placeOrder(c, addressId);
    const p = await paymentRow(order.orderId);
    const body = { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_webhook_1', order_id: p.provider_order_id, amount: order.payment.amountPaise, method: 'card' } } } };

    const forged = await request(app).post('/api/v1/payments/webhook').set('Content-Type', 'application/json').set('X-Razorpay-Signature', 'deadbeef').send(JSON.stringify(body));
    expect(forged.status).toBe(400);
    const wrongAmount = await signedWebhook({ ...body, payload: { payment: { entity: { ...body.payload.payment.entity, amount: 100 } } } });
    expect(wrongAmount.status).toBe(400);
    expect((await c.get(`/orders/${order.orderId}`)).body.order.status).toBe('PENDING');

    const ok = await signedWebhook(body, 'evt_1');
    expect(ok.body.status).toBe('ok');
    const dup = await signedWebhook(body, 'evt_1');
    expect(dup.body.status).toBe('duplicate');
    expect((await c.get(`/orders/${order.orderId}`)).body.order.status).toBe('CONFIRMED');
    expect(await stock(v.variantId)).toEqual({ on_hand: 27, reserved: 0 });
  });

  it('waits for capture when a payment is only authorized', async () => {
    const v = await prepVariant({ stock: 30 });
    const { c, addressId } = await shopper();
    await c.post('/cart/items', { variantId: v.variantId, quantity: 1 });
    const order = await placeOrder(c, addressId);
    const sim = await c.post('/payments/mock/checkout', { orderId: order.orderId, outcome: 'success' });
    const { getPaymentProvider } = await import('../src/modules/payments/provider.js');
    (getPaymentProvider() as MockProvider).setPaymentStatus(sim.body.razorpay_payment_id, 'authorized');
    const res = await c.post('/payments/verify', { orderId: order.orderId, razorpayOrderId: sim.body.razorpay_order_id, razorpayPaymentId: sim.body.razorpay_payment_id, razorpaySignature: sim.body.razorpay_signature });
    expect(res.body.status).toBe('AWAITING_CAPTURE');
    expect((await paymentRow(order.orderId)).status).toBe('AUTHORIZED');
    expect((await c.get(`/orders/${order.orderId}`)).body.order.status).toBe('PENDING');
  });

  it('applies a coupon at checkout and records one redemption per customer', async () => {
    const v = await prepVariant({ stock: 100 });
    const { c, addressId } = await shopper();
    await c.post('/cart/items', { variantId: v.variantId, quantity: Math.ceil(600 / v.price) });
    const order = await placeOrder(c, addressId, 'WELCOME10');
    const o = (await pool.query(`SELECT discount_total::float8 AS d, grand_total::float8 AS g, subtotal::float8 + tax_total::float8 + shipping_total::float8 AS gross FROM orders WHERE id = $1`, [order.orderId])).rows[0];
    expect(o.d).toBeGreaterThan(0);
    expect(o.g).toBeCloseTo(o.gross - o.d, 2);
    await payWithMock(c, order);
    await c.post('/cart/items', { variantId: v.variantId, quantity: Math.ceil(600 / v.price) });
    const second = await c.post('/checkout', { addressId, couponCode: 'WELCOME10', idempotencyKey: key() });
    expect(second.body.error.code).toBe('COUPON_INVALID');
  });
});

describe('inventory safety', () => {
  it('never oversells when two shoppers check out the last stock at the same time', async () => {
    const v = await prepVariant({ stock: 10 });
    const a = await shopper();
    const b = await shopper();
    await a.c.post('/cart/items', { variantId: v.variantId, quantity: 6 }).expect(201);
    await b.c.post('/cart/items', { variantId: v.variantId, quantity: 6 }).expect(201);

    const results = await Promise.all([
      a.c.post('/checkout', { addressId: a.addressId, idempotencyKey: key() }),
      b.c.post('/checkout', { addressId: b.addressId, idempotencyKey: key() }),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('CART_INVALID');
    expect(await stock(v.variantId)).toEqual({ on_hand: 10, reserved: 6 });
  });

  it('releases reservations when payment times out, and refunds a payment that arrives late', async () => {
    const v = await prepVariant({ stock: 20 });
    const { c, addressId } = await shopper();
    await c.post('/cart/items', { variantId: v.variantId, quantity: 5 });
    const order = await placeOrder(c, addressId);
    const sim = await c.post('/payments/mock/checkout', { orderId: order.orderId, outcome: 'success' }); // user paid, but too late

    await pool.query(`UPDATE orders SET reservation_expires_at = now() - interval '1 minute' WHERE id = $1`, [order.orderId]);
    expect(await expirePendingOrders()).toBe(1);
    expect(await stock(v.variantId)).toEqual({ on_hand: 20, reserved: 0 });
    expect((await c.get(`/orders/${order.orderId}`)).body.order.status).toBe('CANCELLED');
    expect((await c.get('/cart')).body.lines).toHaveLength(1); // cart untouched
    expect((await c.get(`/orders/${order.orderId}/payment`)).status).toBe(409);

    const late = await signedWebhook({ event: 'payment.captured', payload: { payment: { entity: { id: sim.body.razorpay_payment_id, order_id: sim.body.razorpay_order_id, amount: order.payment.amountPaise, method: 'upi' } } } });
    expect(late.status).toBe(200);
    const detail = (await c.get(`/orders/${order.orderId}`)).body.order as OrderDetail;
    expect(detail.status).toBe('CANCELLED');
    expect(detail.refunds).toEqual([expect.objectContaining({ reason: 'LATE_PAYMENT', status: 'PROCESSED', amount: order.grandTotal })]);
    expect(detail.payment!.status).toBe('REFUNDED');
    expect(await stock(v.variantId)).toEqual({ on_hand: 20, reserved: 0 }); // stock not deducted for a refunded order
  });
});

describe('cancellations and returns', () => {
  it('cancels an unpaid order by releasing stock', async () => {
    const v = await prepVariant({ stock: 20 });
    const { c, addressId } = await shopper();
    await c.post('/cart/items', { variantId: v.variantId, quantity: 4 });
    const order = await placeOrder(c, addressId);
    const res = await c.post(`/orders/${order.orderId}/cancel`, { reason: 'Changed my mind' });
    expect(res.body.order.status).toBe('CANCELLED');
    expect(await stock(v.variantId)).toEqual({ on_hand: 20, reserved: 0 });
  });

  it('cancels one seller’s part of a paid order with a partial refund and restock', async () => {
    const a = await prepVariant({ stock: 20, seller: 'noyyal' });
    const b = await prepVariant({ stock: 20, seller: 'sanganer' });
    const { c, addressId } = await shopper();
    await c.post('/cart/items', { variantId: a.variantId, quantity: 2 });
    await c.post('/cart/items', { variantId: b.variantId, quantity: 3 });
    const order = await placeOrder(c, addressId);
    await payWithMock(c, order);

    const before = (await c.get(`/orders/${order.orderId}`)).body.order as OrderDetail;
    const target = before.sellerOrders.find((so) => so.seller.slug === 'sanganer')!;
    const res = await c.post(`/orders/${order.orderId}/cancel`, { reason: 'Ordered wrong colour', sellerOrderId: target.id });
    const after = res.body.order as OrderDetail;
    expect(after.status).toBe('CONFIRMED'); // the other seller's part is still live
    expect(after.sellerOrders.find((so) => so.id === target.id)!.status).toBe('CANCELLED');
    expect(after.refunds).toEqual([expect.objectContaining({ amount: target.total, status: 'PROCESSED' })]);
    expect(after.payment!.status).toBe('PARTIALLY_REFUNDED');
    expect(await stock(b.variantId)).toEqual({ on_hand: 20, reserved: 0 });
    expect(await stock(a.variantId)).toEqual({ on_hand: 18, reserved: 0 });
  });

  it('refuses to cancel dispatched orders and only accepts returns after delivery', async () => {
    const v = await prepVariant({ stock: 20 });
    const { c, addressId } = await shopper();
    await c.post('/cart/items', { variantId: v.variantId, quantity: 2 });
    const order = await placeOrder(c, addressId);
    await payWithMock(c, order);
    const itemId = ((await c.get(`/orders/${order.orderId}`)).body.order as OrderDetail).sellerOrders[0]!.items[0]!.id;

    expect((await c.post(`/orders/${order.orderId}/returns`, { orderItemId: itemId, quantity: 1, reason: 'Colour is different from the photo' })).body.error.code).toBe('NOT_ELIGIBLE');
    await pool.query(`UPDATE seller_orders SET status = 'SHIPPED' WHERE order_id = $1`, [order.orderId]);
    expect((await c.post(`/orders/${order.orderId}/cancel`, { reason: 'Too slow' })).body.error.code).toBe('ORDER_NOT_CANCELLABLE');

    await markDelivered(order.orderId);
    expect((await c.post(`/orders/${order.orderId}/returns`, { orderItemId: itemId, quantity: 5, reason: 'Colour is different from the photo' })).status).toBe(400);
    const ret = await c.post(`/orders/${order.orderId}/returns`, { orderItemId: itemId, quantity: 1, reason: 'Colour is different from the photo' });
    expect(ret.status).toBe(201);
    expect(ret.body.order.status).toBe('RETURN_REQUESTED');
    expect(ret.body.order.returns).toHaveLength(1);
  });

  it('keeps orders private to their owner', async () => {
    const v = await prepVariant({ stock: 20 });
    const { c, addressId } = await shopper();
    await c.post('/cart/items', { variantId: v.variantId, quantity: 1 });
    const order = await placeOrder(c, addressId);
    const other = await shopper();
    expect((await other.c.get(`/orders/${order.orderId}`)).status).toBe(404);
    expect((await other.c.post(`/orders/${order.orderId}/cancel`, { reason: 'hijack attempt' })).status).toBe(404);
    expect((await other.c.post('/payments/mock/checkout', { orderId: order.orderId, outcome: 'success' })).status).toBe(404);
  });
});

describe('reviews, wishlist and notifications', () => {
  it('allows one verified review after delivery and updates the rating', async () => {
    const v = await prepVariant({ stock: 20 });
    const { c, addressId } = await shopper('reviewer.name@example.com');
    const write = (body: object) => c.post(`/products/${v.productId}/reviews`, body);
    expect((await write({ rating: 5 })).body.error.code).toBe('NOT_ELIGIBLE');

    await c.post('/cart/items', { variantId: v.variantId, quantity: 1 });
    const order = await placeOrder(c, addressId);
    await payWithMock(c, order);
    expect((await write({ rating: 5 })).status).toBe(403); // paid but not delivered
    await markDelivered(order.orderId);
    expect((await c.get(`/products/${v.productId}/reviews/eligibility`)).body.canReview).toBe(true);

    expect((await write({ rating: 4, title: 'Lovely hand', body: 'Soft and true to colour.' })).body.status).toBe('APPROVED');
    expect((await write({ rating: 1 })).status).toBe(403); // once per product
    const list = (await request(app).get(`/api/v1/products/${v.productId}/reviews`)).body;
    expect(list).toMatchObject({ total: 1, average: 4, distribution: { 4: 1 } });
    expect(list.items[0].authorName).toBe('Asha P.');
    const product = (await request(app).get(`/api/v1/products/${v.productId}`)).body.product;
    expect(product).toMatchObject({ rating: 4, reviewCount: 1 });
  });

  it('holds reviews with links for moderation', async () => {
    const { needsModeration } = await import('../src/modules/reviews/reviews.routes.js');
    expect(needsModeration('great fabric, buy cheaper at www.example.com')).toBe(true);
    expect(needsModeration('Great drape and colour')).toBe(false);
  });

  it('saves and removes wishlist items idempotently', async () => {
    const v = await prepVariant({ stock: 5 });
    const { c } = await shopper();
    await c.post('/wishlist/items', { productId: v.productId }).expect(201);
    await c.post('/wishlist/items', { productId: v.productId }).expect(201);
    expect((await c.get('/wishlist')).body.productIds).toEqual([v.productId]);
    await c.del(`/wishlist/items/${v.productId}`).expect(204);
    expect((await c.get('/wishlist')).body.items).toHaveLength(0);
  });

  it('lists and marks only the caller’s notifications', async () => {
    const { s, c } = await shopper();
    const other = await shopper();
    await pool.query(`INSERT INTO notifications (user_id, type, title) VALUES ($1, 'T', 'mine'), ($2, 'T', 'theirs')`, [s.userId, other.s.userId]);
    const mine = (await c.get('/notifications')).body;
    expect(mine.items.map((n: { title: string }) => n.title)).toEqual(['mine']);
    await c.post('/notifications/read', {}).expect(204);
    expect((await c.get('/notifications')).body.unread).toBe(0);
    expect((await other.c.get('/notifications')).body.unread).toBe(1);
  });
});
