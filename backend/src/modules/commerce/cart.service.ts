/**
 * Cart pricing and validation. The SAME functions price the cart page and the
 * checkout transaction, so what the shopper sees is exactly what they are charged.
 */
import type { CartIssueCode, CartLine, CartView, MoneySummary, PriceUnit } from '@threadkart/shared';
import { MAX_SWATCHES_PER_ORDER, UNIT_LABEL, unitPriceFor } from '@threadkart/shared';
import type { Queryable } from '../../db/pool.js';
import { allocate, couponDiscount, isValidQuantity, lineAmounts, round2, shippingFor, type CouponRule } from '../../lib/pricing.js';

export interface CartRow {
  id: string;
  quantity: number;
  is_swatch: boolean;
  variant_id: string;
  sku: string;
  colour_name: string | null;
  size_label: string | null;
  colour_hex: string | null;
  width_inches: number | null;
  pack_label: string | null;
  base_price: number;
  moq: number;
  qty_step: number;
  swatch_price: number | null;
  variant_active: boolean;
  product_id: string;
  product_slug: string;
  product_name: string;
  price_unit: PriceUnit;
  product_status: string;
  is_retail_enabled: boolean;
  seller_id: string;
  seller_slug: string;
  seller_name: string;
  seller_location: string | null;
  seller_status: string;
  tax_rate: number;
  available: number;
  low_stock_threshold: number;
  tiers: { minQuantity: number; unitPrice: number }[];
  image: string | null;
}

export async function loadCartRows(db: Queryable, userId: string): Promise<CartRow[]> {
  const { rows } = await db.query<CartRow>(
    `SELECT ci.id, ci.quantity::float8 AS quantity, ci.is_swatch,
            v.id AS variant_id, v.sku, v.colour_name, v.size_label, v.colour_hex, v.width_inches::float8 AS width_inches, v.pack_label,
            v.base_price::float8 AS base_price, v.moq::float8 AS moq, v.qty_step::float8 AS qty_step,
            v.swatch_price::float8 AS swatch_price, v.is_active AS variant_active,
            p.id AS product_id, p.slug AS product_slug, p.name AS product_name, p.price_unit, p.status AS product_status, p.is_retail_enabled,
            s.id AS seller_id, s.slug AS seller_slug, s.business_name AS seller_name, s.display_location AS seller_location, s.status AS seller_status,
            c.tax_rate::float8 AS tax_rate,
            greatest(coalesce(i.quantity_on_hand - i.quantity_reserved, 0), 0)::float8 AS available,
            coalesce(i.low_stock_threshold, 0)::float8 AS low_stock_threshold,
            coalesce((SELECT json_agg(json_build_object('minQuantity', t.min_quantity::float8, 'unitPrice', t.unit_price::float8) ORDER BY t.min_quantity)
                        FROM price_tiers t WHERE t.variant_id = v.id), '[]') AS tiers,
            coalesce((SELECT url FROM product_images pi WHERE pi.variant_id = v.id ORDER BY sort_order LIMIT 1),
                     (SELECT url FROM product_images pi WHERE pi.product_id = p.id ORDER BY is_primary DESC, sort_order LIMIT 1)) AS image
       FROM carts ct
       JOIN cart_items ci ON ci.cart_id = ct.id
       JOIN product_variants v ON v.id = ci.variant_id
       JOIN products p ON p.id = v.product_id
       JOIN sellers s ON s.id = p.seller_id
       JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventory i ON i.variant_id = v.id
      WHERE ct.user_id = $1
      ORDER BY ci.added_at, ci.id`,
    [userId],
  );
  return rows;
}

const qtyText = (n: number, unit: PriceUnit) => `${Number(n.toFixed(2))} ${unit === 'METRE' ? 'm' : UNIT_LABEL[unit]}`;

export function variantLabel(r: Pick<CartRow, 'colour_name' | 'size_label' | 'width_inches' | 'pack_label' | 'is_swatch'>): string {
  const parts = [r.colour_name, r.size_label ? `Size ${r.size_label}` : null, r.width_inches ? `${r.width_inches}"` : null, r.pack_label].filter(Boolean);
  if (r.is_swatch) parts.unshift('Swatch');
  return parts.join(' · ');
}

/** Validates one line. Returns null if it can be bought as-is. */
export function lineIssue(r: CartRow, swatchIndex: number): { code: CartIssueCode; message: string } | null {
  if (r.product_status !== 'ACTIVE' || r.seller_status !== 'APPROVED' || !r.variant_active) {
    return { code: 'UNAVAILABLE', message: 'This fabric is no longer available.' };
  }
  if (r.available <= 0) return { code: 'OUT_OF_STOCK', message: 'Out of stock.' };
  if (r.is_swatch) {
    if (r.swatch_price === null) return { code: 'SWATCH_UNAVAILABLE', message: 'Swatches are no longer offered for this fabric.' };
    if (swatchIndex >= MAX_SWATCHES_PER_ORDER) return { code: 'TOO_MANY_SWATCHES', message: `Up to ${MAX_SWATCHES_PER_ORDER} swatches per order.` };
    return null;
  }
  const q = isValidQuantity(r.quantity, r.moq, r.qty_step);
  if (!q.ok && q.code === 'BELOW_MOQ') return { code: 'BELOW_MOQ', message: `Minimum order is ${qtyText(r.moq, r.price_unit)}.` };
  if (!q.ok) return { code: 'BAD_STEP', message: `Order in steps of ${qtyText(r.qty_step, r.price_unit)}.` };
  if (r.quantity > r.available) return { code: 'INSUFFICIENT_STOCK', message: `Only ${qtyText(r.available, r.price_unit)} available.` };
  return null;
}

export interface PricedLine {
  row: CartRow;
  unitPrice: number;
  amounts: ReturnType<typeof lineAmounts>;
  issue: ReturnType<typeof lineIssue>;
}

export interface PricedSellerGroup {
  sellerId: string;
  seller: { slug: string; name: string; location: string | null };
  lines: PricedLine[];
  goodsTotal: number;
  taxIncluded: number;
  subtotalExTax: number;
  shipping: number;
  discount: number;
}

export interface PricedCart {
  lines: PricedLine[];
  groups: PricedSellerGroup[];
  summary: MoneySummary & { subtotalExTax: number };
  valid: boolean;
}

export function priceCart(rows: CartRow[], coupon: CouponRule | null): PricedCart {
  let swatchCount = 0;
  const lines: PricedLine[] = rows.map((row) => {
    const issue = lineIssue(row, row.is_swatch ? swatchCount : 0);
    if (row.is_swatch) swatchCount++;
    const unitPrice = row.is_swatch ? (row.swatch_price ?? 0) : unitPriceFor(row.base_price, row.tiers, row.quantity);
    return { row, unitPrice, amounts: lineAmounts(unitPrice, row.quantity, row.tax_rate), issue };
  });

  const bySeller = new Map<string, PricedLine[]>();
  for (const l of lines) bySeller.set(l.row.seller_id, [...(bySeller.get(l.row.seller_id) ?? []), l]);

  const groups: PricedSellerGroup[] = [...bySeller.entries()].map(([sellerId, ls]) => {
    const goodsTotal = round2(ls.reduce((s, l) => s + l.amounts.total, 0));
    return {
      sellerId,
      seller: { slug: ls[0]!.row.seller_slug, name: ls[0]!.row.seller_name, location: ls[0]!.row.seller_location },
      lines: ls,
      goodsTotal,
      taxIncluded: round2(ls.reduce((s, l) => s + l.amounts.tax, 0)),
      subtotalExTax: round2(ls.reduce((s, l) => s + l.amounts.subtotal, 0)),
      shipping: ls.length ? shippingFor(goodsTotal, ls.every((l) => l.row.is_swatch)) : 0,
      discount: 0,
    };
  });

  const itemsTotal = round2(groups.reduce((s, g) => s + g.goodsTotal, 0));
  const discount = coupon ? couponDiscount(itemsTotal, coupon) : 0;
  allocate(discount, groups.map((g) => g.goodsTotal)).forEach((d, i) => (groups[i]!.discount = d));
  const shipping = round2(groups.reduce((s, g) => s + g.shipping, 0));
  const taxIncluded = round2(groups.reduce((s, g) => s + g.taxIncluded, 0));
  const subtotalExTax = round2(groups.reduce((s, g) => s + g.subtotalExTax, 0));

  return {
    lines,
    groups,
    summary: { itemsTotal, taxIncluded, subtotalExTax, shipping, discount, grandTotal: round2(itemsTotal + shipping - discount) },
    valid: lines.length > 0 && lines.every((l) => !l.issue),
  };
}

export interface LoadedCoupon extends CouponRule {
  id: string;
  code: string;
  description: string | null;
}

/** Looks up a coupon and checks it can be used by this user. Minimum order is checked by the caller. */
export async function findCoupon(db: Queryable, code: string, userId: string): Promise<{ coupon?: LoadedCoupon; error?: string }> {
  const { rows } = await db.query(
    `SELECT c.id, c.code, c.description, c.discount_type, c.discount_value::float8 AS value, c.min_order_amount::float8 AS min,
            c.max_discount::float8 AS max, c.is_active, c.starts_at, c.ends_at, c.usage_limit, c.used_count,
            EXISTS (SELECT 1 FROM coupon_redemptions r WHERE r.coupon_id = c.id AND r.user_id = $2) AS used_by_me
       FROM coupons c WHERE c.code = $1`,
    [code, userId],
  );
  const c = rows[0];
  const now = Date.now();
  if (!c || !c.is_active) return { error: 'This coupon code is not valid.' };
  if (new Date(c.starts_at).getTime() > now || (c.ends_at && new Date(c.ends_at).getTime() <= now)) return { error: 'This coupon is not active right now.' };
  if (c.usage_limit !== null && c.used_count >= c.usage_limit) return { error: 'This coupon has been fully redeemed.' };
  if (c.used_by_me) return { error: 'You have already used this coupon.' };
  return {
    coupon: { id: c.id, code: c.code, description: c.description, discountType: c.discount_type, discountValue: c.value, minOrderAmount: c.min, maxDiscount: c.max },
  };
}

export function toCartView(priced: PricedCart, coupon: LoadedCoupon | null, couponError: string | null): CartView {
  const lines: CartLine[] = priced.lines.map(({ row: r, unitPrice, amounts, issue }) => {
    const next = r.is_swatch ? null : r.tiers.find((t) => t.minQuantity > r.quantity) ?? null;
    return {
      id: r.id,
      productId: r.product_id,
      productSlug: r.product_slug,
      name: r.product_name,
      variantId: r.variant_id,
      variantLabel: variantLabel(r),
      colourHex: r.colour_hex,
      image: r.image,
      priceUnit: r.price_unit,
      isSwatch: r.is_swatch,
      quantity: r.quantity,
      unitPrice,
      basePrice: r.base_price,
      lineTotal: amounts.total,
      moq: r.moq,
      qtyStep: r.qty_step,
      available: r.available,
      seller: { slug: r.seller_slug, name: r.seller_name },
      nextTier: next,
      issue,
    };
  });
  const { subtotalExTax: _ex, ...summary } = priced.summary;
  return {
    lines,
    groups: priced.groups.map((g) => ({
      seller: g.seller,
      lineIds: g.lines.map((l) => l.row.id),
      itemsTotal: g.goodsTotal,
      shipping: g.shipping,
      freeShippingGap: g.shipping > 0 ? round2(999 - g.goodsTotal) : 0,
    })),
    summary,
    coupon: coupon && priced.summary.discount > 0 ? { code: coupon.code, description: coupon.description, discount: priced.summary.discount } : null,
    couponError,
    canCheckout: priced.valid,
    count: lines.length,
  };
}

/** Builds the cart view, applying `couponCode` if valid; an invalid coupon never blocks the cart. */
export async function cartView(db: Queryable, userId: string, couponCode?: string): Promise<CartView> {
  const rows = await loadCartRows(db, userId);
  let coupon: LoadedCoupon | null = null;
  let couponError: string | null = null;
  if (couponCode) {
    const r = await findCoupon(db, couponCode, userId);
    coupon = r.coupon ?? null;
    couponError = r.error ?? null;
  }
  const priced = priceCart(rows, coupon);
  if (coupon && priced.summary.discount === 0 && rows.length) {
    couponError = `Add items worth ₹${coupon.minOrderAmount.toLocaleString('en-IN')} or more to use ${coupon.code}.`;
  }
  return toCartView(priced, coupon, couponError);
}
