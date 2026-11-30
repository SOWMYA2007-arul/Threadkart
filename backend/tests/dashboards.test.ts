import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ProductInput } from '@threadkart/shared';
import { pool } from '../src/db/pool.js';
import { seed, SAMPLE_SELLER_PASSWORD } from '../scripts/seed.js';
import { app, createAdmin, login, PASSWORD, refreshWith, registerCustomer, sessionFrom, type Session } from './helpers.js';

const fx = (f: string) => resolve(import.meta.dirname, 'fixtures', f);
const as = (s: Session) => ({
  get: (p: string) => request(app).get(`/api/v1${p}`).set('Authorization', `Bearer ${s.accessToken}`),
  post: (p: string, body?: object) => request(app).post(`/api/v1${p}`).set('Authorization', `Bearer ${s.accessToken}`).send(body ?? {}),
  put: (p: string, body: object) => request(app).put(`/api/v1${p}`).set('Authorization', `Bearer ${s.accessToken}`).send(body),
  patch: (p: string, body: object) => request(app).patch(`/api/v1${p}`).set('Authorization', `Bearer ${s.accessToken}`).send(body),
  upload: (p: string, file: string, fields: Record<string, string> = {}) => {
    let r = request(app).post(`/api/v1${p}`).set('Authorization', `Bearer ${s.accessToken}`).attach('file', file);
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return r;
  },
});

const sampleSeller = async (key: string) => as(sessionFrom(await login(`${key}@sample.threadkart.local`, SAMPLE_SELLER_PASSWORD)));

async function newPendingSeller() {
  const res = await request(app).post('/api/v1/auth/register/seller').send({
    fullName: 'Nisha Rao', email: `nisha-${randomUUID().slice(0, 6)}@weaves.in`, password: PASSWORD, businessName: 'Rao Weaves', sellerType: 'WEAVER',
  });
  const s = sessionFrom(res);
  return { s, c: as(s), sellerId: res.body.user.seller.id as string };
}

async function customer() {
  const s = await registerCustomer(`c-${randomUUID().slice(0, 8)}@example.com`);
  await pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [s.userId]);
  const c = as(s);
  const a = await c.post('/users/me/addresses', { recipientName: 'Asha Patel', phone: '9876543210', line1: '12 MG Road', city: 'Surat', state: 'Gujarat', postalCode: '395003' });
  return { s, c, addressId: a.body.address.id as string };
}

async function buy(c: ReturnType<typeof as>, addressId: string, variantId: string, quantity: number) {
  await c.post('/cart/items', { variantId, quantity }).expect(201);
  const order = (await c.post('/checkout', { addressId, idempotencyKey: randomUUID().replace(/-/g, '') }).expect(201)).body;
  const sim = await c.post('/payments/mock/checkout', { orderId: order.orderId, outcome: 'success' });
  await c.post('/payments/verify', { orderId: order.orderId, razorpayOrderId: sim.body.razorpay_order_id, razorpayPaymentId: sim.body.razorpay_payment_id, razorpaySignature: sim.body.razorpay_signature }).expect(200);
  return order.orderId as string;
}

const validProduct = (over: Partial<ProductInput> = {}): ProductInput => ({
  name: 'Indigo Dabu Hand Block Cotton',
  categorySlug: 'prints-block',
  description: 'Mud-resist dabu print in natural indigo on soft 60s cotton. Each metre shows small irregularities from the hand process.',
  material: 'COTTON',
  pattern: 'ETHNIC',
  weaveType: 'PLAIN',
  gsm: 110,
  usageTags: ['KURTA', 'DRESS'],
  occasionTags: ['CASUAL'],
  priceUnit: 'METRE',
  retail: true,
  wholesale: true,
  fibres: [{ fibre: 'Cotton', percentage: 100 }],
  variants: [
    { colourName: 'Indigo', colourHex: '#2E3A87', colourFamily: 'BLUE', widthInches: 44, basePrice: 240, moq: 1, qtyStep: 0.5, swatchPrice: 60, initialStock: 80, tiers: [{ minQuantity: 25, unitPrice: 220 }, { minQuantity: 50, unitPrice: 200 }] },
    { colourName: 'Rust', colourHex: '#B7472A', colourFamily: 'ORANGE', widthInches: 44, basePrice: 250, initialStock: 30 },
  ],
  ...over,
});

/** A sample seller's variant with known stock. */
async function variantOf(sellerSlug: string, stock = 50) {
  const { rows } = await pool.query(
    `SELECT v.id, v.product_id FROM product_variants v JOIN products p ON p.id = v.product_id JOIN sellers s ON s.id = p.seller_id
      WHERE s.slug = $1 AND p.price_unit = 'METRE' AND p.is_retail_enabled AND v.is_active ORDER BY v.sku LIMIT 1`,
    [sellerSlug],
  );
  await pool.query('UPDATE product_variants SET moq = 1, qty_step = 0.5 WHERE id = $1', [rows[0].id]);
  await pool.query('UPDATE inventory SET quantity_on_hand = $2, quantity_reserved = 0 WHERE variant_id = $1', [rows[0].id, stock]);
  return { variantId: rows[0].id as string, productId: rows[0].product_id as string };
}

beforeEach(async () => {
  await seed({ syntheticEvents: false });
});

describe('seller isolation', () => {
  it('a seller can never read or change another seller’s products, stock or orders', async () => {
    const tapti = await sampleSeller('tapti');
    const ganga = await sampleSeller('ganga');
    const theirs = await variantOf('ganga');
    expect((await tapti.get(`/seller/products/${theirs.productId}`)).status).toBe(404);
    expect((await tapti.put(`/seller/products/${theirs.productId}`, validProduct())).status).toBe(404);
    expect((await tapti.post(`/seller/inventory/${theirs.variantId}/adjust`, { change: 100, reason: 'RESTOCK', note: 'steal' })).status).toBe(404);

    const { c, addressId } = await customer();
    const orderId = await buy(c, addressId, theirs.variantId, 1);
    const { rows } = await pool.query('SELECT id FROM seller_orders WHERE order_id = $1', [orderId]);
    expect((await tapti.get(`/seller/orders/${rows[0].id}`)).status).toBe(404);
    expect((await tapti.post(`/seller/orders/${rows[0].id}/status`, { status: 'PROCESSING' })).status).toBe(404);
    expect((await ganga.get(`/seller/orders/${rows[0].id}`)).status).toBe(200);
    expect((await c.get('/seller/products')).status).toBe(403);
  });
});

describe('listing lifecycle', () => {
  it('validates textile rules in the editor', async () => {
    const tapti = await sampleSeller('tapti');
    const bad = await tapti.post('/seller/products', validProduct({
      fibres: [{ fibre: 'Cotton', percentage: 60 }, { fibre: 'Linen', percentage: 30 }],
      variants: [{ colourName: 'X', colourHex: '#000000', colourFamily: 'BLACK', basePrice: 100, mrp: 80, tiers: [{ minQuantity: 10, unitPrice: 120 }] }],
    }));
    expect(bad.status).toBe(400);
    const paths = bad.body.error.details.map((d: { path: string }) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['fibres', 'variants.0.mrp', 'variants.0.tiers.0.unitPrice']));
  });

  it('draft → photos → review → live, with metadata stripped and history-safe edits', async () => {
    const tapti = await sampleSeller('tapti');
    const created = await tapti.post('/seller/products', validProduct());
    expect(created.status).toBe(201);
    const p = created.body.product;
    expect(p.status).toBe('DRAFT');
    expect((await request(app).get(`/api/v1/products/${p.id}`)).status).toBe(404); // not public yet

    expect((await tapti.post(`/seller/products/${p.id}/submit`)).body.error.message).toMatch(/photo/);
    expect((await tapti.upload(`/seller/products/${p.id}/images`, fx('fake-image.jpg'))).status).toBe(415);
    expect((await tapti.upload(`/seller/products/${p.id}/images`, fx('too-small.png'))).status).toBe(400);
    const up = await tapti.upload(`/seller/products/${p.id}/images`, fx('fabric-with-gps.jpg'), { variantId: p.input.variants[0].id });
    expect(up.status).toBe(201);
    const image = up.body.product.images[0];
    expect(image).toMatchObject({ isPrimary: true, width: 420, height: 420, variantId: p.input.variants[0].id });
    const served = await request(app).get(image.url).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(served.status).toBe(200);
    expect((served.body as Buffer).includes(Buffer.from('PhoneMaker'))).toBe(false); // EXIF gone

    const submitted = await tapti.post(`/seller/products/${p.id}/submit`);
    expect(submitted.body.product.status).toBe('PENDING_REVIEW');
    const admin = as(await createAdmin());
    const queue = await admin.get('/admin/products?status=PENDING_REVIEW');
    expect(queue.body.items.map((i: { id: string }) => i.id)).toContain(p.id);
    expect((await admin.post(`/admin/products/${p.id}/decision`, { decision: 'REJECT' })).status).toBe(400); // reason required
    await admin.post(`/admin/products/${p.id}/decision`, { decision: 'APPROVE' }).expect(200);

    const live = await request(app).get(`/api/v1/products/${p.id}`).expect(200);
    expect(live.body.product.variants[0].tiers).toEqual([{ minQuantity: 25, unitPrice: 220 }, { minQuantity: 50, unitPrice: 200 }]);
    expect(live.body.product.variants[0].swatchPrice).toBe(60);

    // Edit: new price, drop the Rust variant. Rust is deactivated, not deleted; slug stays stable once live.
    const edit = validProduct({ name: 'Renamed Dabu Cotton' });
    edit.variants = [{ ...edit.variants[0]!, id: p.input.variants[0].id, basePrice: 260, tiers: [] }];
    const saved = await tapti.put(`/seller/products/${p.id}`, edit);
    expect(saved.status).toBe(200);
    expect(saved.body.product.slug).toBe(p.slug);
    const { rows } = await pool.query('SELECT colour_name, is_active FROM product_variants WHERE product_id = $1 ORDER BY colour_name', [p.id]);
    expect(rows).toEqual([{ colour_name: 'Indigo', is_active: true }, { colour_name: 'Rust', is_active: false }]);
    expect((await request(app).get(`/api/v1/products/${p.id}`)).body.product.variants).toHaveLength(1);

    const audits = await pool.query(`SELECT action FROM audit_logs WHERE entity_id = $1`, [p.id]);
    expect(audits.rows.map((a) => a.action)).toEqual(['PRODUCT_APPROVE']);
  });

  it('sells ready-made garments by size: sizes persist, and the cart and order say which size', async () => {
    const tapti = await sampleSeller('tapti');
    const sized = (size: string, stock: number) => ({ colourName: 'Maroon', colourHex: '#6E1F2A', colourFamily: 'RED' as const, sizeLabel: size, basePrice: 899, moq: 1, qtyStep: 1, initialStock: stock });
    const created = await tapti.post('/seller/products', validProduct({
      name: 'Straight Cotton Kurti', categorySlug: 'dress-materials', priceUnit: 'PIECE', wholesale: false,
      variants: [sized('S', 4), sized('M', 6), sized('L', 0)],
    }));
    expect(created.status).toBe(201);
    const p = created.body.product;
    expect(p.input.variants.map((v: { sizeLabel?: string }) => v.sizeLabel).sort()).toEqual(['L', 'M', 'S']);
    await pool.query(`UPDATE products SET status = 'ACTIVE', published_at = now() WHERE id = $1`, [p.id]); // skip moderation here

    const detail = (await request(app).get(`/api/v1/products/${p.id}`)).body.product;
    const m = detail.variants.find((v: { sizeLabel: string }) => v.sizeLabel === 'M');
    expect(m).toMatchObject({ colourName: 'Maroon', sizeLabel: 'M', available: 6 });

    const { c, addressId } = await customer();
    const orderId = await buy(c, addressId, m.id, 2);
    const { rows } = await pool.query('SELECT variant_label FROM order_items oi JOIN seller_orders so ON so.id = oi.seller_order_id WHERE so.order_id = $1', [orderId]);
    expect(rows[0].variant_label).toBe('Maroon · Size M');
    expect((await request(app).get(`/api/v1/products/${p.id}`)).body.product.variants.find((v: { id: string }) => v.id === m.id).available).toBe(4);
  });

  it('pending sellers can prepare drafts but not publish', async () => {
    const { c } = await newPendingSeller();
    const d = await c.post('/seller/products', validProduct());
    expect(d.status).toBe(201);
    expect((await c.post(`/seller/products/${d.body.product.id}/submit`)).status).toBe(403);
  });

  it('archives, restores and takes down listings', async () => {
    const tapti = await sampleSeller('tapti');
    const v = await variantOf('tapti');
    await tapti.post(`/seller/products/${v.productId}/archive`).expect(200);
    expect((await request(app).get(`/api/v1/products/${v.productId}`)).status).toBe(404);
    expect((await tapti.post(`/seller/products/${v.productId}/restore`)).body.product.status).toBe('DRAFT');

    const admin = as(await createAdmin());
    const other = await variantOf('noyyal');
    await admin.post(`/admin/products/${other.productId}/decision`, { decision: 'TAKEDOWN', reason: 'Misleading composition' }).expect(200);
    expect((await request(app).get(`/api/v1/products/${other.productId}`)).status).toBe(404);
  });
});

describe('inventory', () => {
  it('restocks and adjusts through the ledger, never below reserved stock', async () => {
    const tapti = await sampleSeller('tapti');
    const v = await variantOf('tapti', 20);
    await pool.query('UPDATE inventory SET quantity_reserved = 5 WHERE variant_id = $1', [v.variantId]);
    expect((await tapti.post(`/seller/inventory/${v.variantId}/adjust`, { change: 10, reason: 'RESTOCK', note: 'New bolt from mill' })).body).toEqual({ onHand: 30, reserved: 5, available: 25 });
    expect((await tapti.post(`/seller/inventory/${v.variantId}/adjust`, { change: -26, reason: 'ADJUSTMENT', note: 'Damaged' })).status).toBe(409);
    expect((await tapti.post(`/seller/inventory/${v.variantId}/adjust`, { change: -3, reason: 'RESTOCK', note: 'oops' })).status).toBe(400);
    const moves = (await tapti.get(`/seller/inventory/${v.variantId}/movements`)).body.items;
    expect(moves[0]).toMatchObject({ type: 'RESTOCK', quantity: 10, note: 'New bolt from mill' });
    const low = (await tapti.get('/seller/inventory?low=true')).body.items;
    expect(low.every((i: { isLow: boolean }) => i.isLow)).toBe(true);
  });
});

describe('fulfilment, returns and analytics', () => {
  it('moves an order through preparing → shipped → delivered, then handles a return with refund and restock', async () => {
    const tapti = await sampleSeller('tapti');
    const v = await variantOf('tapti', 40);
    const { s, c, addressId } = await customer();
    const orderId = await buy(c, addressId, v.variantId, 4);

    const list = (await tapti.get('/seller/orders')).body;
    const so = list.items.find((i: { orderNumber: string }) => i);
    expect(so).toMatchObject({ status: 'CONFIRMED', customerFirstName: 'Asha', city: 'Surat' });

    expect((await tapti.post(`/seller/orders/${so.id}/status`, { status: 'DELIVERED' })).status).toBe(409);
    await tapti.post(`/seller/orders/${so.id}/status`, { status: 'PROCESSING' }).expect(200);
    expect((await tapti.post(`/seller/orders/${so.id}/status`, { status: 'SHIPPED' })).status).toBe(400); // tracking required
    const shipped = await tapti.post(`/seller/orders/${so.id}/status`, { status: 'SHIPPED', carrier: 'Delhivery', trackingNumber: 'DLV123456', trackingUrl: 'https://track.example/DLV123456' });
    expect(shipped.body.order.shipment).toMatchObject({ carrier: 'Delhivery', trackingNumber: 'DLV123456', status: 'IN_TRANSIT' });
    await tapti.post(`/seller/orders/${so.id}/status`, { status: 'DELIVERED' }).expect(200);

    const detail = (await c.get(`/orders/${orderId}`)).body.order;
    expect(detail.status).toBe('DELIVERED');
    expect(detail.sellerOrders[0].shipment.trackingNumber).toBe('DLV123456');
    const notes = await pool.query(`SELECT type FROM notifications WHERE user_id = $1 ORDER BY id`, [s.userId]);
    expect(notes.rows.map((n) => n.type)).toEqual(expect.arrayContaining(['ORDER_PROCESSING', 'ORDER_SHIPPED', 'ORDER_DELIVERED']));
    expect((await c.get(`/products/${v.productId}/reviews/eligibility`)).body.canReview).toBe(true);

    // Return 1 of 4 metres
    const item = detail.sellerOrders[0].items[0];
    await c.post(`/orders/${orderId}/returns`, { orderItemId: item.id, quantity: 1, reason: 'One metre has a printing flaw' }).expect(201);
    const sod = (await tapti.get(`/seller/orders/${so.id}`)).body.order;
    const ret = sod.returns[0];
    expect((await tapti.post(`/seller/returns/${ret.id}`, { decision: 'REJECT' })).status).toBe(400); // note required
    expect((await tapti.post(`/seller/returns/${ret.id}`, { decision: 'RECEIVE' })).status).toBe(409); // must approve first
    await tapti.post(`/seller/returns/${ret.id}`, { decision: 'APPROVE' }).expect(200);
    await tapti.post(`/seller/returns/${ret.id}`, { decision: 'RECEIVE', note: 'Checked, flaw confirmed' }).expect(200);

    const after = (await c.get(`/orders/${orderId}`)).body.order;
    expect(after.sellerOrders[0].status).toBe('DELIVERED'); // partial return: 3 of 4 m kept
    expect(after.refunds).toEqual([expect.objectContaining({ reason: 'RETURN', status: 'PROCESSED', amount: item.unitPrice })]);
    expect(after.payment.status).toBe('PARTIALLY_REFUNDED');
    const inv = await pool.query('SELECT quantity_on_hand::float8 AS q FROM inventory WHERE variant_id = $1', [v.variantId]);
    expect(inv.rows[0].q).toBe(37); // 40 - 4 sold + 1 returned (checked before the second return)

    // Return the remaining 3 m: now everything is back, so the shipment is RETURNED.
    await c.post(`/orders/${orderId}/returns`, { orderItemId: item.id, quantity: 3, reason: 'Changed my mind about the rest' }).expect(201);
    const ret2 = (await tapti.get(`/seller/orders/${so.id}`)).body.order.returns.find((r: { status: string }) => r.status === 'REQUESTED');
    await tapti.post(`/seller/returns/${ret2.id}`, { decision: 'APPROVE' }).expect(200);
    await tapti.post(`/seller/returns/${ret2.id}`, { decision: 'RECEIVE' }).expect(200);
    const full = (await c.get(`/orders/${orderId}`)).body.order;
    expect(full.sellerOrders[0].status).toBe('RETURNED');
    expect(full.refunds.reduce((s: number, r: { amount: number }) => s + r.amount, 0)).toBeCloseTo(item.lineTotal, 2);

    const a = (await tapti.get('/seller/analytics?days=30')).body;
    expect(a.totals).toMatchObject({ orders: 1, units: 4, revenue: item.lineTotal });
    expect(a.totals.refunds).toBeCloseTo(item.lineTotal, 2);
    expect(a.topProducts[0].productId).toBe(v.productId);
    expect(a.daily.length).toBeGreaterThanOrEqual(30);
  });
});

describe('seller verification and admin approval', () => {
  it('uploads private documents that only admins can open, then approves the seller', async () => {
    const { c, sellerId } = await newPendingSeller();
    expect((await c.upload('/seller/me/documents', fx('fake-image.jpg'), { documentType: 'GST_CERTIFICATE' })).status).toBe(415);
    await c.upload('/seller/me/documents', fx('document.pdf'), { documentType: 'GST_CERTIFICATE' }).expect(201);
    const me = (await c.get('/seller/me')).body.seller;
    const doc = me.documents[0];
    expect(doc).toMatchObject({ documentType: 'GST_CERTIFICATE', status: 'PENDING', fileName: 'document.pdf' });
    expect((await c.get(`/admin/sellers/${sellerId}/documents/${doc.id}`)).status).toBe(403);

    const admin = as(await createAdmin());
    const file = await admin.get(`/admin/sellers/${sellerId}/documents/${doc.id}`);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['cache-control']).toBe('private, no-store');

    expect((await admin.post(`/admin/sellers/${sellerId}/decision`, { decision: 'SUSPEND', reason: 'x' })).status).toBe(409); // not approved yet
    await admin.post(`/admin/sellers/${sellerId}/decision`, { decision: 'APPROVE' }).expect(200);
    const after = (await c.get('/seller/me')).body.seller;
    expect(after.status).toBe('APPROVED');
    expect(after.documents[0].status).toBe('APPROVED');
    const audits = (await admin.get('/admin/audit?action=SELLER')).body.items.map((a: { action: string }) => a.action);
    expect(audits).toEqual(expect.arrayContaining(['SELLER_APPROVE', 'SELLER_DOCUMENT_VIEWED']));
  });

  it('suspending a seller hides their listings and blocks changes until reinstated', async () => {
    const admin = as(await createAdmin());
    const { rows } = await pool.query(`SELECT id FROM sellers WHERE slug = 'tapti'`);
    const v = await variantOf('tapti');
    await admin.post(`/admin/sellers/${rows[0].id}/decision`, { decision: 'SUSPEND', reason: 'Repeated late dispatch' }).expect(200);
    expect((await request(app).get(`/api/v1/products/${v.productId}`)).status).toBe(404);
    const tapti = await sampleSeller('tapti');
    expect((await tapti.post('/seller/products', validProduct())).status).toBe(403);
    expect((await tapti.get('/seller/products')).status).toBe(200); // can still read
    await admin.post(`/admin/sellers/${rows[0].id}/decision`, { decision: 'REINSTATE' }).expect(200);
    expect((await request(app).get(`/api/v1/products/${v.productId}`)).status).toBe(200);
  });
});

describe('admin console', () => {
  it('suspends customers (revoking sessions) but never admins or themselves', async () => {
    const adminSession = await createAdmin();
    const admin = as(adminSession);
    const { s } = await customer();
    expect((await admin.post(`/admin/users/${s.userId}/action`, { decision: 'SUSPEND' })).status).toBe(400);
    await admin.post(`/admin/users/${s.userId}/action`, { decision: 'SUSPEND', reason: 'Fraudulent chargebacks' }).expect(200);
    expect((await refreshWith(s)).status).toBe(401);
    expect((await login(s.userId ? (await pool.query('SELECT email FROM users WHERE id = $1', [s.userId])).rows[0].email : '')).body.error.code).toBe('ACCOUNT_SUSPENDED');
    expect((await admin.post(`/admin/users/${adminSession.userId}/action`, { decision: 'SUSPEND', reason: 'x' })).status).toBe(409);
    const other = await createAdmin('second-admin@threadkart.test');
    expect((await admin.post(`/admin/users/${other.userId}/action`, { decision: 'SUSPEND', reason: 'x' })).status).toBe(403);
    await admin.post(`/admin/users/${s.userId}/action`, { decision: 'REACTIVATE' }).expect(200);
    const users = (await admin.get('/admin/users?role=CUSTOMER')).body;
    expect(users.items[0]).toMatchObject({ role: 'CUSTOMER', status: 'ACTIVE' });
  });

  it('sends a locked-out user a single-use password reset link, audited, never for admins or themselves', async () => {
    const adminSession = await createAdmin();
    const admin = as(adminSession);
    const { s } = await customer();
    const email = (await pool.query('SELECT email FROM users WHERE id = $1', [s.userId])).rows[0].email as string;
    expect((await as(s).post(`/admin/users/${s.userId}/password-reset`, {})).status).toBe(403);
    const res = await admin.post(`/admin/users/${s.userId}/password-reset`, {}).expect(200);
    const token = new URL(res.body.resetUrl as string).searchParams.get('token')!;
    await request(app).post('/api/v1/auth/reset-password').send({ token, password: 'Brand-new-pass#2026' }).expect(200); // pragma: allowlist secret
    expect((await login(email, 'Brand-new-pass#2026')).status).toBe(200);
    expect((await request(app).post('/api/v1/auth/reset-password').send({ token, password: 'Another-pass#2026' })).status).toBe(400); // pragma: allowlist secret
    const { rows } = await pool.query(`SELECT action FROM audit_logs WHERE entity_id = $1 AND action = 'USER_PASSWORD_RESET_SENT'`, [s.userId]);
    expect(rows).toHaveLength(1);
    expect((await admin.post(`/admin/users/${adminSession.userId}/password-reset`, {})).status).toBe(409);
    const other = await createAdmin('third-admin@threadkart.test');
    expect((await admin.post(`/admin/users/${other.userId}/password-reset`, {})).status).toBe(403);
  });

  it('moderates held reviews and counts approved ones in the rating', async () => {
    const admin = as(await createAdmin());
    const v = await variantOf('noyyal');
    const { s, c, addressId } = await customer();
    const orderId = await buy(c, addressId, v.variantId, 1);
    await pool.query(`INSERT INTO order_status_history (seller_order_id, to_status) SELECT id, 'DELIVERED' FROM seller_orders WHERE order_id = $1`, [orderId]);
    expect((await c.post(`/products/${v.productId}/reviews`, { rating: 5, body: 'Great, see www.example.com' })).body.status).toBe('PENDING');
    const queue = (await admin.get('/admin/reviews')).body.items;
    expect(queue).toHaveLength(1);
    await admin.post(`/admin/reviews/${queue[0].id}/decision`, { decision: 'APPROVE' }).expect(200);
    expect((await request(app).get(`/api/v1/products/${v.productId}`)).body.product).toMatchObject({ rating: 5, reviewCount: 1 });
    expect(s).toBeTruthy();
  });

  it('manages categories with two-level nesting and audits changes', async () => {
    const admin = as(await createAdmin());
    await admin.post('/admin/categories', { name: 'Kalamkari', parentSlug: 'printed-fabrics', taxRate: 5 }).expect(201);
    expect((await admin.post('/admin/categories', { name: 'Kalamkari', parentSlug: 'printed-fabrics' })).status).toBe(409);
    expect((await admin.post('/admin/categories', { name: 'Too Deep', parentSlug: 'kalamkari' })).status).toBe(400);
    await admin.put('/admin/categories/kalamkari', { name: 'Kalamkari', parentSlug: 'printed-fabrics', taxRate: 12, isActive: true }).expect(200);
    const cats = (await admin.get('/admin/categories')).body.items;
    expect(cats.find((c: { slug: string }) => c.slug === 'kalamkari')).toMatchObject({ taxRate: 12, parentSlug: 'printed-fabrics' });
    const tree = (await request(app).get('/api/v1/categories')).body.categories;
    expect(tree.find((c: { slug: string }) => c.slug === 'printed-fabrics').children.map((c: { slug: string }) => c.slug)).toContain('kalamkari');
  });

  it('lets customers raise one open dispute that admins resolve', async () => {
    const admin = as(await createAdmin());
    const v = await variantOf('awadh');
    const { s, c, addressId } = await customer();
    const orderId = await buy(c, addressId, v.variantId, 1);
    await c.post(`/orders/${orderId}/disputes`, { subject: 'Parcel arrived damaged', description: 'The outer box was torn and the fabric is stained.' }).expect(201);
    expect((await c.post(`/orders/${orderId}/disputes`, { subject: 'Again', description: 'Another complaint about the same order.' })).status).toBe(409);
    const d = (await admin.get('/admin/disputes')).body.items[0];
    expect(d).toMatchObject({ status: 'OPEN', subject: 'Parcel arrived damaged' });
    expect((await admin.patch(`/admin/disputes/${d.id}`, { status: 'RESOLVED' })).status).toBe(400);
    await admin.patch(`/admin/disputes/${d.id}`, { status: 'RESOLVED', resolution: 'Seller agreed to replace; refund issued for shipping.' }).expect(200);
    expect((await c.get(`/orders/${orderId}/disputes`)).body.items[0].status).toBe('RESOLVED');
    const n = await pool.query(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'DISPUTE_UPDATED'`, [s.userId]);
    expect(n.rows[0].n).toBe(1);

    const overview = (await admin.get('/admin/overview')).body;
    expect(overview.last30Days.orders).toBe(1);
    expect(overview.daily).toHaveLength(30);
    const orders = (await admin.get(`/admin/orders?q=${encodeURIComponent('c-')}`)).body;
    expect(orders.items[0].id).toBe(orderId);
    expect((await admin.get(`/admin/orders/${orderId}`)).body.customer.email).toMatch(/^c-/);
  });
});
