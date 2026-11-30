import { describe, expect, it } from 'vitest';
import { allocate, couponDiscount, isValidQuantity, lineAmounts, shippingFor } from '../src/lib/pricing.js';

describe('pricing rules', () => {
  it('extracts inclusive GST per line and keeps total = subtotal + tax', () => {
    expect(lineAmounts(105, 1, 5)).toEqual({ total: 105, tax: 5, subtotal: 100 });
    const l = lineAmounts(133.33, 2.5, 5);
    expect(l.total).toBe(333.33);
    expect(Math.round((l.subtotal + l.tax) * 100) / 100).toBe(l.total);
  });

  it('charges shipping per seller with free and swatch-only rules', () => {
    expect(shippingFor(999, false)).toBe(0);
    expect(shippingFor(998.99, false)).toBe(79);
    expect(shippingFor(120, true)).toBe(40);
  });

  it('caps percentage coupons and respects minimum order', () => {
    const welcome = { discountType: 'PERCENT' as const, discountValue: 10, minOrderAmount: 500, maxDiscount: 200 };
    expect(couponDiscount(499, welcome)).toBe(0);
    expect(couponDiscount(1000, welcome)).toBe(100);
    expect(couponDiscount(5000, welcome)).toBe(200);
    expect(couponDiscount(300, { discountType: 'FLAT', discountValue: 500, minOrderAmount: 0, maxDiscount: null })).toBe(300);
  });

  it('allocates discounts proportionally with an exact sum', () => {
    const shares = allocate(100, [1, 1, 1]);
    expect(shares).toEqual([33.33, 33.33, 33.34]);
    expect(allocate(0, [5, 5])).toEqual([0, 0]);
  });

  it('validates MOQ and quantity steps without float errors', () => {
    expect(isValidQuantity(2.5, 1, 0.5)).toEqual({ ok: true });
    expect(isValidQuantity(0.5, 1, 0.5)).toEqual({ ok: false, code: 'BELOW_MOQ' });
    expect(isValidQuantity(1.3, 1, 0.5)).toEqual({ ok: false, code: 'BAD_STEP' });
    expect(isValidQuantity(0.3 * 3, 0.3, 0.3)).toEqual({ ok: true }); // 0.8999999999999999
  });
});
