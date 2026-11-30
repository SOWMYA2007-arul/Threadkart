/**
 * Pricing rules (pure functions, unit-tested).
 *
 * - Listed prices are GST-INCLUSIVE (what shoppers see is what they pay for goods).
 *   GST is extracted per line: tax = total × r / (100 + r).
 * - Shipping is charged per seller (each seller ships separately):
 *     goods from that seller >= FREE_SHIPPING_THRESHOLD -> free
 *     swatch-only parcel                                -> SWATCH_SHIPPING
 *     otherwise                                         -> STANDARD_SHIPPING
 * - Coupons are platform-funded and applied to the goods total; the discount is
 *   allocated to sellers in proportion to their goods value (needed for partial refunds).
 * All money is rounded to paise with round-half-up.
 */
import { FREE_SHIPPING_THRESHOLD, STANDARD_SHIPPING, SWATCH_SHIPPING } from '@threadkart/shared';

export { FREE_SHIPPING_THRESHOLD, STANDARD_SHIPPING, SWATCH_SHIPPING };

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function lineAmounts(unitPrice: number, quantity: number, taxRate: number) {
  const total = round2(unitPrice * quantity);
  const tax = round2((total * taxRate) / (100 + taxRate));
  return { total, tax, subtotal: round2(total - tax) };
}

export function shippingFor(goodsTotal: number, swatchOnly: boolean): number {
  if (goodsTotal >= FREE_SHIPPING_THRESHOLD) return 0;
  return swatchOnly ? SWATCH_SHIPPING : STANDARD_SHIPPING;
}

export interface CouponRule {
  discountType: 'PERCENT' | 'FLAT';
  discountValue: number;
  minOrderAmount: number;
  maxDiscount: number | null;
}

export function couponDiscount(goodsTotal: number, c: CouponRule): number {
  if (goodsTotal < c.minOrderAmount) return 0;
  let d = c.discountType === 'PERCENT' ? (goodsTotal * c.discountValue) / 100 : c.discountValue;
  if (c.maxDiscount !== null) d = Math.min(d, c.maxDiscount);
  return round2(Math.min(d, goodsTotal));
}

/** Splits `amount` across `weights` proportionally; the last share absorbs rounding so the sum is exact. */
export function allocate(amount: number, weights: number[]): number[] {
  const total = weights.reduce((s, w) => s + w, 0);
  if (amount === 0 || total === 0) return weights.map(() => 0);
  const shares = weights.map((w) => round2((amount * w) / total));
  const diff = round2(amount - shares.reduce((s, x) => s + x, 0));
  shares[shares.length - 1] = round2(shares[shares.length - 1]! + diff);
  return shares;
}

/** True if quantity is >= moq and an exact multiple of the step (tolerant to float error). */
export function isValidQuantity(quantity: number, moq: number, step: number): { ok: true } | { ok: false; code: 'BELOW_MOQ' | 'BAD_STEP' } {
  if (quantity + 1e-9 < moq) return { ok: false, code: 'BELOW_MOQ' };
  const ratio = quantity / step;
  if (Math.abs(ratio - Math.round(ratio)) > 1e-6) return { ok: false, code: 'BAD_STEP' };
  return { ok: true };
}

export const toPaise = (rupees: number) => Math.round(rupees * 100);
