/**
 * Seller product management.
 *
 * Variants that already appear in orders are never deleted. Removing one from the
 * editor deactivates it instead, so order history and invoices stay intact.
 * Stock for EXISTING variants is changed only through inventory adjustments
 * (an audited ledger); the editor sets opening stock for new variants only.
 */
import type { ProductInputParsed } from '@threadkart/shared';
import type { Queryable } from '../../db/pool.js';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { AppError, errors } from '../../lib/errors.js';
import { randomToken } from '../../lib/crypto.js';
import { getStorage } from '../../lib/storage.js';
import { notifyAdmins } from './context.js';

const slugify = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 180) || 'fabric';

async function uniqueSlug(db: Queryable, sellerId: string, name: string, exceptId?: string) {
  const base = slugify(name);
  for (let i = 0; i < 5; i++) {
    const slug = i === 0 ? base : `${base}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    const { rowCount } = await db.query('SELECT 1 FROM products WHERE seller_id = $1 AND slug = $2 AND ($3::uuid IS NULL OR id <> $3)', [sellerId, slug, exceptId ?? null]);
    if (!rowCount) return slug;
  }
  return `${base}-${Date.now()}`;
}

async function categoryId(db: Queryable, slug: string): Promise<number> {
  const { rows } = await db.query<{ id: number }>('SELECT id FROM categories WHERE slug = $1 AND is_active', [slug]);
  if (!rows[0]) throw new AppError(400, 'VALIDATION_ERROR', 'Choose a valid category', [{ path: 'categorySlug', message: 'Choose a valid category' }]);
  return rows[0].id;
}

async function writeVariants(db: Queryable, productId: string, sellerId: string, userId: string, variants: ProductInputParsed['variants']) {
  const { rows: existing } = await db.query<{ id: string }>('SELECT id FROM product_variants WHERE product_id = $1', [productId]);
  const existingIds = new Set(existing.map((r) => r.id));
  const keptIds = new Set<string>();
  const { rows: seller } = await db.query<{ slug: string }>('SELECT slug FROM sellers WHERE id = $1', [sellerId]);
  let firstActive: string | null = null;

  for (const v of variants) {
    let id = v.id;
    const values = [v.colourName, v.colourHex, v.colourFamily, v.designName ?? null, v.widthInches ?? null, v.packLabel ?? null, v.basePrice, v.mrp ?? null, v.moq, v.qtyStep, v.swatchPrice ?? null, v.isActive, v.sizeLabel ?? null];
    if (id) {
      if (!existingIds.has(id)) throw new AppError(400, 'VALIDATION_ERROR', 'A variant does not belong to this product.');
      await db.query(
        `UPDATE product_variants SET colour_name=$2, colour_hex=$3, colour_family=$4, design_name=$5, width_inches=$6, pack_label=$7,
                base_price=$8, mrp=$9, moq=$10, qty_step=$11, swatch_price=$12, is_active=$13, size_label=$14, is_default=false WHERE id = $1`,
        [id, ...values],
      );
      await db.query('UPDATE inventory SET low_stock_threshold = $2 WHERE variant_id = $1', [id, v.lowStockThreshold]);
    } else {
      const sku = `TK-${seller[0]!.slug.slice(0, 3).toUpperCase()}-${randomToken(4).toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO product_variants (product_id, sku, colour_name, colour_hex, colour_family, design_name, width_inches, pack_label,
                                       base_price, mrp, moq, qty_step, swatch_price, is_active, size_label)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [productId, sku, ...values],
      );
      id = rows[0]!.id;
      await db.query('INSERT INTO inventory (variant_id, quantity_on_hand, low_stock_threshold) VALUES ($1, $2, $3)', [id, v.initialStock, v.lowStockThreshold]);
      if (v.initialStock > 0) {
        await db.query(
          `INSERT INTO stock_movements (variant_id, movement_type, quantity, reference_type, note, created_by) VALUES ($1, 'RESTOCK', $2, 'MANUAL', 'Opening stock', $3)`,
          [id, v.initialStock, userId],
        );
      }
    }
    keptIds.add(id);
    if (v.isActive && !firstActive) firstActive = id;
    await db.query('DELETE FROM price_tiers WHERE variant_id = $1', [id]);
    for (const t of v.tiers) await db.query('INSERT INTO price_tiers (variant_id, min_quantity, unit_price) VALUES ($1, $2, $3)', [id, t.minQuantity, t.unitPrice]);
  }
  // Variants removed in the editor are deactivated, never deleted (order history references them).
  const removed = [...existingIds].filter((id) => !keptIds.has(id));
  if (removed.length) await db.query('UPDATE product_variants SET is_active = false, is_default = false WHERE id = ANY($1::uuid[])', [removed]);
  if (firstActive) await db.query('UPDATE product_variants SET is_default = true WHERE id = $1', [firstActive]);
}

async function writeFibres(db: Queryable, productId: string, fibres: ProductInputParsed['fibres']) {
  await db.query('DELETE FROM product_fibres WHERE product_id = $1', [productId]);
  for (const f of fibres) await db.query('INSERT INTO product_fibres (product_id, fibre, percentage) VALUES ($1, $2, $3)', [productId, f.fibre, f.percentage]);
}

export async function createProduct(sellerId: string, userId: string, p: ProductInputParsed): Promise<string> {
  return withTransaction(async (db) => {
    const cat = await categoryId(db, p.categorySlug);
    const slug = await uniqueSlug(db, sellerId, p.name);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO products (seller_id, category_id, name, slug, description, material, pattern, weave_type, texture, gsm, usage_tags,
                             occasion_tags, price_unit, is_retail_enabled, is_wholesale_enabled, care_instructions, shipping_info, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'DRAFT') RETURNING id`,
      [sellerId, cat, p.name, slug, p.description, p.material, p.pattern, p.weaveType ?? null, p.texture ?? null, p.gsm ?? null,
       p.usageTags, p.occasionTags, p.priceUnit, p.retail, p.wholesale, p.careInstructions ?? null, p.shippingInfo ?? null],
    );
    const id = rows[0]!.id;
    await writeFibres(db, id, p.fibres);
    await writeVariants(db, id, sellerId, userId, p.variants);
    return id;
  });
}

export async function updateProduct(sellerId: string, userId: string, productId: string, p: ProductInputParsed): Promise<void> {
  await withTransaction(async (db) => {
    const { rows } = await db.query<{ status: string }>('SELECT status FROM products WHERE id = $1 AND seller_id = $2 FOR UPDATE', [productId, sellerId]);
    if (!rows[0]) throw errors.notFound('Product not found');
    if (rows[0].status === 'ARCHIVED') throw new AppError(409, 'CONFLICT', 'Restore this product before editing it.');
    const cat = await categoryId(db, p.categorySlug);
    // Keep public URLs stable once a product has been live; drafts follow their name.
    const slugSql = rows[0].status === 'DRAFT' ? await uniqueSlug(db, sellerId, p.name, productId) : null;
    await db.query(
      `UPDATE products SET category_id=$3, name=$4, slug=coalesce($5, slug), description=$6, material=$7, pattern=$8, weave_type=$9, texture=$10,
              gsm=$11, usage_tags=$12, occasion_tags=$13, price_unit=$14, is_retail_enabled=$15, is_wholesale_enabled=$16,
              care_instructions=$17, shipping_info=$18
        WHERE id = $1 AND seller_id = $2`,
      [productId, sellerId, cat, p.name, slugSql, p.description, p.material, p.pattern, p.weaveType ?? null, p.texture ?? null, p.gsm ?? null,
       p.usageTags, p.occasionTags, p.priceUnit, p.retail, p.wholesale, p.careInstructions ?? null, p.shippingInfo ?? null],
    );
    await writeFibres(db, productId, p.fibres);
    await writeVariants(db, productId, sellerId, userId, p.variants);
  });
}

export async function changeProductStatus(sellerId: string, sellerStatus: string, productId: string, action: 'submit' | 'archive' | 'restore') {
  await withTransaction(async (db) => {
    const { rows } = await db.query<{ status: string; name: string; images: number }>(
      `SELECT status, name, (SELECT count(*)::int FROM product_images WHERE product_id = p.id) AS images FROM products p WHERE id = $1 AND seller_id = $2 FOR UPDATE`,
      [productId, sellerId],
    );
    const p = rows[0];
    if (!p) throw errors.notFound('Product not found');
    if (action === 'submit') {
      if (sellerStatus !== 'APPROVED') throw new AppError(403, 'FORBIDDEN', 'Your business must be approved before listings can go live. You can keep preparing drafts.');
      if (!['DRAFT', 'REJECTED'].includes(p.status)) throw new AppError(409, 'CONFLICT', 'Only drafts or rejected listings can be submitted.');
      if (p.images < 1) throw new AppError(409, 'CONFLICT', 'Add at least one photo before submitting.');
      await db.query(`UPDATE products SET status = 'PENDING_REVIEW', submitted_at = now(), rejection_reason = NULL WHERE id = $1`, [productId]);
      await notifyAdmins(db, { type: 'PRODUCT_SUBMITTED', title: `New listing to review: ${p.name}`, link: '/admin/catalogue' });
    } else if (action === 'archive') {
      if (p.status === 'ARCHIVED') return;
      await db.query(`UPDATE products SET status = 'ARCHIVED' WHERE id = $1`, [productId]);
    } else {
      if (p.status !== 'ARCHIVED') throw new AppError(409, 'CONFLICT', 'Only archived listings can be restored.');
      await db.query(`UPDATE products SET status = 'DRAFT', published_at = published_at WHERE id = $1`, [productId]);
    }
  });
}

/** Full editable payload for the editor (and admin review). Pass sellerId = null for admin access. */
export async function editableProduct(sellerId: string | null, productId: string) {
  const { rows } = await pool.query(
    `SELECT p.*, c.slug AS category_slug, s.business_name, s.slug AS seller_slug
       FROM products p JOIN categories c ON c.id = p.category_id JOIN sellers s ON s.id = p.seller_id
      WHERE p.id = $1 AND ($2::uuid IS NULL OR p.seller_id = $2)`,
    [productId, sellerId],
  );
  const p = rows[0];
  if (!p) throw errors.notFound('Product not found');
  const [fibres, variants, images] = await Promise.all([
    pool.query('SELECT fibre, percentage::float8 AS percentage FROM product_fibres WHERE product_id = $1 ORDER BY percentage DESC', [productId]),
    pool.query(
      `SELECT v.*, i.quantity_on_hand::float8 AS on_hand, i.quantity_reserved::float8 AS reserved, i.low_stock_threshold::float8 AS threshold,
              coalesce((SELECT json_agg(json_build_object('minQuantity', t.min_quantity::float8, 'unitPrice', t.unit_price::float8) ORDER BY t.min_quantity) FROM price_tiers t WHERE t.variant_id = v.id), '[]') AS tiers
         FROM product_variants v LEFT JOIN inventory i ON i.variant_id = v.id WHERE v.product_id = $1 ORDER BY v.is_active DESC, v.is_default DESC, v.created_at`,
      [productId],
    ),
    pool.query('SELECT id, url, alt_text, variant_id, is_primary, sort_order, width_px, height_px FROM product_images WHERE product_id = $1 ORDER BY is_primary DESC, sort_order, created_at', [productId]),
  ]);
  const n = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));
  return {
    id: p.id,
    slug: p.slug,
    status: p.status,
    rejectionReason: p.rejection_reason,
    submittedAt: p.submitted_at,
    publishedAt: p.published_at,
    seller: { name: p.business_name, slug: p.seller_slug },
    input: {
      name: p.name, categorySlug: p.category_slug, description: p.description, material: p.material, pattern: p.pattern,
      weaveType: p.weave_type ?? undefined, texture: p.texture ?? undefined, gsm: p.gsm ?? undefined, usageTags: p.usage_tags, occasionTags: p.occasion_tags,
      priceUnit: p.price_unit, retail: p.is_retail_enabled, wholesale: p.is_wholesale_enabled, careInstructions: p.care_instructions ?? undefined,
      shippingInfo: p.shipping_info ?? undefined, fibres: fibres.rows,
      variants: variants.rows.map((v) => ({
        id: v.id, colourName: v.colour_name ?? '', colourHex: v.colour_hex ?? '#cccccc', colourFamily: v.colour_family ?? 'MULTI', designName: v.design_name ?? undefined, sizeLabel: v.size_label ?? undefined,
        widthInches: n(v.width_inches), packLabel: v.pack_label ?? undefined, basePrice: Number(v.base_price), mrp: n(v.mrp), moq: Number(v.moq), qtyStep: Number(v.qty_step),
        swatchPrice: n(v.swatch_price), lowStockThreshold: Number(v.threshold ?? 10), initialStock: 0, isActive: v.is_active, tiers: v.tiers,
      })),
    },
    stock: Object.fromEntries(variants.rows.map((v) => [v.id, { sku: v.sku, onHand: Number(v.on_hand ?? 0), reserved: Number(v.reserved ?? 0) }])),
    images: images.rows.map((i) => ({ id: i.id, url: i.url, alt: i.alt_text, variantId: i.variant_id, isPrimary: i.is_primary, width: i.width_px, height: i.height_px })),
  };
}

export const MAX_IMAGES = 8;

export async function addImage(sellerId: string, productId: string, file: { buffer: Buffer; type: 'image/jpeg' | 'image/png' | 'image/webp'; width: number | null; height: number | null }, variantId?: string, alt?: string) {
  const { rows } = await pool.query<{ name: string; n: number }>(
    `SELECT name, (SELECT count(*)::int FROM product_images WHERE product_id = p.id) AS n FROM products p WHERE id = $1 AND seller_id = $2`,
    [productId, sellerId],
  );
  if (!rows[0]) throw errors.notFound('Product not found');
  if (rows[0].n >= MAX_IMAGES) throw new AppError(409, 'CONFLICT', `Up to ${MAX_IMAGES} photos per listing.`);
  if (variantId) {
    const { rowCount } = await pool.query('SELECT 1 FROM product_variants WHERE id = $1 AND product_id = $2', [variantId, productId]);
    if (!rowCount) throw new AppError(400, 'VALIDATION_ERROR', 'That colour does not belong to this product.');
  }
  const stored = await getStorage().putPublic(file.buffer, file.type, 'products');
  try {
    const { rows: img } = await pool.query<{ id: string }>(
      `INSERT INTO product_images (product_id, variant_id, url, storage_key, alt_text, width_px, height_px, sort_order, is_primary)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [productId, variantId ?? null, stored.url, stored.key, alt?.slice(0, 200) ?? rows[0].name, file.width, file.height, rows[0].n, rows[0].n === 0],
    );
    return img[0]!.id;
  } catch (err) {
    await getStorage().remove(stored.key, 'public'); // don't leave orphaned files
    throw err;
  }
}

export async function updateImage(sellerId: string, productId: string, imageId: string, patch: { isPrimary?: boolean; variantId?: string | null; altText?: string }) {
  await withTransaction(async (db) => {
    const { rows } = await db.query(
      `SELECT i.id FROM product_images i JOIN products p ON p.id = i.product_id WHERE i.id = $1 AND p.id = $2 AND p.seller_id = $3`,
      [imageId, productId, sellerId],
    );
    if (!rows[0]) throw errors.notFound('Image not found');
    if (patch.variantId) {
      const { rowCount } = await db.query('SELECT 1 FROM product_variants WHERE id = $1 AND product_id = $2', [patch.variantId, productId]);
      if (!rowCount) throw new AppError(400, 'VALIDATION_ERROR', 'That colour does not belong to this product.');
    }
    if (patch.isPrimary) {
      await db.query('UPDATE product_images SET is_primary = false WHERE product_id = $1', [productId]);
      await db.query('UPDATE product_images SET is_primary = true WHERE id = $1', [imageId]);
    }
    if (patch.variantId !== undefined) await db.query('UPDATE product_images SET variant_id = $2 WHERE id = $1', [imageId, patch.variantId]);
    if (patch.altText !== undefined) await db.query('UPDATE product_images SET alt_text = $2 WHERE id = $1', [imageId, patch.altText.slice(0, 200)]);
  });
}

export async function deleteImage(sellerId: string, productId: string, imageId: string) {
  const key = await withTransaction(async (db) => {
    const { rows } = await db.query<{ storage_key: string; is_primary: boolean }>(
      `DELETE FROM product_images i USING products p WHERE i.product_id = p.id AND i.id = $1 AND p.id = $2 AND p.seller_id = $3 RETURNING i.storage_key, i.is_primary`,
      [imageId, productId, sellerId],
    );
    if (!rows[0]) throw errors.notFound('Image not found');
    if (rows[0].is_primary) {
      await db.query(`UPDATE product_images SET is_primary = true WHERE id = (SELECT id FROM product_images WHERE product_id = $1 ORDER BY sort_order, created_at LIMIT 1)`, [productId]);
    }
    return rows[0].storage_key;
  });
  if (!key.startsWith('seed/')) await getStorage().remove(key, 'public');
}
