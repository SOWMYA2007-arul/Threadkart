import { Router } from 'express';
import { z } from 'zod';
import { DOCUMENT_TYPES, productInputSchema, returnDecisionSchema, sellerOrderUpdateSchema, sellerProfileSchema, stockAdjustSchema, type ProductInputParsed } from '@threadkart/shared';
import type pg from 'pg';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { AppError, errors } from '../../lib/errors.js';
import { getStorage } from '../../lib/storage.js';
import { authenticate, requireAuth, requireRole } from '../../middleware/auth.js';
import { checkUpload, singleFile } from '../../middleware/upload.js';
import { validateBody } from '../../middleware/validate.js';
import { loadSeller, notifyAdmins, requireActiveSeller, seller } from './context.js';
import { adjustStock, decideReturn, listInventory, listSellerOrders, sellerAnalytics, sellerOrderDetail, stockMovements, updateSellerOrderStatus } from './ops.service.js';
import { addImage, changeProductStatus, createProduct, deleteImage, editableProduct, updateImage, updateProduct } from './products.service.js';

const uuid = z.uuid();
const id = (raw: unknown, what = 'Not found') => {
  const r = uuid.safeParse(raw);
  if (!r.success) throw errors.notFound(what);
  return r.data;
};

export function sellerRouter(): Router {
  const r = Router();
  r.use(authenticate, requireRole('SELLER'), loadSeller);
  const write = requireActiveSeller;

  // ---------------------------------------------------------------- profile & verification
  r.get('/me', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT s.id, s.business_name AS "businessName", s.slug, s.seller_type AS "sellerType", s.gstin, s.status, s.description,
              s.display_location AS "displayLocation", s.rejection_reason AS "rejectionReason", s.created_at AS "createdAt",
              coalesce((SELECT json_agg(json_build_object('id', d.id, 'documentType', d.document_type, 'fileName', d.file_name, 'status', d.status, 'notes', d.notes, 'createdAt', d.created_at) ORDER BY d.created_at)
                         FROM seller_verifications d WHERE d.seller_id = s.id), '[]') AS documents,
              (SELECT count(*)::int FROM products p WHERE p.seller_id = s.id AND p.status <> 'ARCHIVED') AS "productCount"
         FROM sellers s WHERE s.id = $1`,
      [seller(req).id],
    );
    res.json({ seller: rows[0] });
  });

  r.patch('/me', write, validateBody(sellerProfileSchema), async (req, res) => {
    try {
      await pool.query(
        `UPDATE sellers SET description = coalesce($2, description), display_location = coalesce($3, display_location), gstin = coalesce($4, gstin) WHERE id = $1`,
        [seller(req).id, req.body.description ?? null, req.body.displayLocation ?? null, req.body.gstin ?? null],
      );
    } catch (err) {
      if ((err as pg.DatabaseError).code === '23505') throw errors.gstinTaken();
      throw err;
    }
    res.json({ ok: true });
  });

  r.post('/me/documents', write, singleFile, async (req, res) => {
    const documentType = z.enum(DOCUMENT_TYPES, { error: 'Choose a document type' }).parse(req.body?.documentType);
    const file = checkUpload(req.file, ['application/pdf', 'image/jpeg', 'image/png']);
    const s = seller(req);
    const { rows: c } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM seller_verifications WHERE seller_id = $1', [s.id]);
    if (c[0]!.n >= 10) throw new AppError(409, 'CONFLICT', 'Up to 10 documents.');
    const stored = await getStorage().putPrivate(file.buffer, file.type, 'seller-docs');
    await withTransaction(async (db) => {
      await db.query(
        `INSERT INTO seller_verifications (seller_id, document_type, document_url, storage_key, content_type, file_name) VALUES ($1, $2, $3, $3, $4, $5)`,
        [s.id, documentType, stored.key, file.type, file.originalName],
      );
      if (s.status === 'PENDING') await notifyAdmins(db, { type: 'SELLER_DOCUMENT', title: `${s.businessName} uploaded a verification document`, link: '/admin/sellers' });
    });
    res.status(201).json({ ok: true });
  });

  r.delete('/me/documents/:id', write, async (req, res) => {
    const { rows } = await pool.query<{ storage_key: string }>(
      `DELETE FROM seller_verifications WHERE id = $1 AND seller_id = $2 AND status = 'PENDING' RETURNING storage_key`,
      [id(req.params.id), seller(req).id],
    );
    if (!rows[0]) throw errors.notFound('Document not found or already reviewed');
    await getStorage().remove(rows[0].storage_key, 'private');
    res.status(204).end();
  });

  // ---------------------------------------------------------------- products
  r.get('/products', async (req, res) => {
    const status = typeof req.query.status === 'string' && /^[A-Z_]{4,20}$/.test(req.query.status) ? req.query.status : null;
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : null;
    const { rows } = await pool.query(
      `SELECT p.id, p.name, p.slug, p.status, p.price_unit AS "priceUnit", p.updated_at AS "updatedAt", p.rejection_reason AS "rejectionReason",
              c.name AS category,
              (SELECT url FROM product_images WHERE product_id = p.id ORDER BY is_primary DESC, sort_order LIMIT 1) AS image,
              (SELECT min(base_price)::float8 FROM product_variants WHERE product_id = p.id AND is_active) AS "priceMin",
              (SELECT count(*)::int FROM product_variants WHERE product_id = p.id AND is_active) AS variants,
              (SELECT coalesce(sum(i.quantity_on_hand - i.quantity_reserved), 0)::float8 FROM inventory i JOIN product_variants v ON v.id = i.variant_id WHERE v.product_id = p.id AND v.is_active) AS available
         FROM products p JOIN categories c ON c.id = p.category_id
        WHERE p.seller_id = $1 AND ($2::product_status IS NULL OR p.status = $2::product_status) AND ($3::text IS NULL OR p.name ILIKE '%' || $3 || '%')
        ORDER BY CASE p.status WHEN 'REJECTED' THEN 0 WHEN 'DRAFT' THEN 1 WHEN 'PENDING_REVIEW' THEN 2 WHEN 'ACTIVE' THEN 3 ELSE 4 END, p.updated_at DESC
        LIMIT 300`,
      [seller(req).id, status, q || null],
    );
    const { rows: counts } = await pool.query(`SELECT status, count(*)::int AS n FROM products WHERE seller_id = $1 GROUP BY status`, [seller(req).id]);
    res.json({ items: rows, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) });
  });

  r.get('/products/:id', async (req, res) => {
    res.json({ product: await editableProduct(seller(req).id, id(req.params.id, 'Product not found')) });
  });

  r.post('/products', write, validateBody(productInputSchema), async (req, res) => {
    const productId = await createProduct(seller(req).id, requireAuth(req).userId, req.body as ProductInputParsed);
    res.status(201).json({ product: await editableProduct(seller(req).id, productId) });
  });

  r.put('/products/:id', write, validateBody(productInputSchema), async (req, res) => {
    const productId = id(req.params.id, 'Product not found');
    await updateProduct(seller(req).id, requireAuth(req).userId, productId, req.body as ProductInputParsed);
    res.json({ product: await editableProduct(seller(req).id, productId) });
  });

  for (const action of ['submit', 'archive', 'restore'] as const) {
    r.post(`/products/:id/${action}`, write, async (req, res) => {
      const productId = id(req.params.id, 'Product not found');
      await changeProductStatus(seller(req).id, seller(req).status, productId, action);
      res.json({ product: await editableProduct(seller(req).id, productId) });
    });
  }

  r.post('/products/:id/images', write, singleFile, async (req, res) => {
    const productId = id(req.params.id, 'Product not found');
    const file = checkUpload(req.file, ['image/jpeg', 'image/png', 'image/webp'], { minSide: 300 });
    const variantId = typeof req.body?.variantId === 'string' && req.body.variantId ? id(req.body.variantId) : undefined;
    await addImage(seller(req).id, productId, file as Parameters<typeof addImage>[2], variantId, typeof req.body?.alt === 'string' ? req.body.alt : undefined);
    res.status(201).json({ product: await editableProduct(seller(req).id, productId) });
  });

  r.patch('/products/:id/images/:imageId', write, validateBody(z.object({ isPrimary: z.boolean().optional(), variantId: z.uuid().nullable().optional(), altText: z.string().max(200).optional() })), async (req, res) => {
    const productId = id(req.params.id, 'Product not found');
    await updateImage(seller(req).id, productId, id(req.params.imageId, 'Image not found'), req.body);
    res.json({ product: await editableProduct(seller(req).id, productId) });
  });

  r.delete('/products/:id/images/:imageId', write, async (req, res) => {
    const productId = id(req.params.id, 'Product not found');
    await deleteImage(seller(req).id, productId, id(req.params.imageId, 'Image not found'));
    res.json({ product: await editableProduct(seller(req).id, productId) });
  });

  // ---------------------------------------------------------------- inventory
  r.get('/inventory', async (req, res) => {
    res.json({ items: await listInventory(seller(req).id, { lowOnly: req.query.low === 'true', q: typeof req.query.q === 'string' ? req.query.q : undefined }) });
  });
  r.post('/inventory/:variantId/adjust', write, validateBody(stockAdjustSchema), async (req, res) => {
    res.json(await adjustStock(seller(req).id, requireAuth(req).userId, id(req.params.variantId, 'Variant not found'), req.body));
  });
  r.get('/inventory/:variantId/movements', async (req, res) => {
    res.json({ items: await stockMovements(seller(req).id, id(req.params.variantId, 'Variant not found')) });
  });

  // ---------------------------------------------------------------- orders & returns
  r.get('/orders', async (req, res) => {
    const status = typeof req.query.status === 'string' && /^[A-Z_]{4,20}$/.test(req.query.status) ? req.query.status : undefined;
    res.json(await listSellerOrders(seller(req).id, status, Math.max(1, Math.min(500, Number(req.query.page) || 1))));
  });
  r.get('/orders/:id', async (req, res) => {
    res.json({ order: await sellerOrderDetail(seller(req).id, id(req.params.id, 'Order not found')) });
  });
  r.post('/orders/:id/status', write, validateBody(sellerOrderUpdateSchema), async (req, res) => {
    const soId = id(req.params.id, 'Order not found');
    await updateSellerOrderStatus(seller(req).id, requireAuth(req).userId, soId, req.body);
    res.json({ order: await sellerOrderDetail(seller(req).id, soId) });
  });
  r.post('/returns/:id', write, validateBody(returnDecisionSchema), async (req, res) => {
    await decideReturn(seller(req).id, requireAuth(req).userId, id(req.params.id, 'Return not found'), req.body.decision, req.body.note);
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- analytics
  r.get('/analytics', async (req, res) => {
    const days = [7, 30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    res.json(await sellerAnalytics(seller(req).id, days));
  });

  return r;
}
