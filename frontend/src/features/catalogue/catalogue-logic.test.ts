import { describe, expect, it } from 'vitest';
import {
  estimateCurtains,
  estimateCushions,
  estimateGarment,
  gsmBand,
  initialVariant,
  sortSizes,
  variantChoices,
  productQuerySchema,
  unitPriceFor,
  widthBucket,
} from '@threadkart/shared';

describe('metre calculator: garments', () => {
  it('uses the conservative (narrower) width bucket', () => {
    expect(widthBucket(36)).toBe(36);
    expect(widthBucket(43)).toBe(36); // 43" is narrower than 44", so needs the 36" quantity
    expect(widthBucket(44)).toBe(44);
    expect(widthBucket(54)).toBe(44);
    expect(widthBucket(58)).toBe(58);
    expect(widthBucket(108)).toBe(58);
  });

  it('kurta at 44" is 2.5 m, at 58" is 2.0 m', () => {
    expect(estimateGarment({ garment: 'KURTA', widthInches: 44 }).metres).toBe(2.5);
    expect(estimateGarment({ garment: 'KURTA', widthInches: 58 }).metres).toBe(2);
  });

  it('applies size, quantity and allowances, then rounds UP to the seller step', () => {
    // 0.8 m blouse × 1.2 (XL) × 3 = 2.88; +10% pattern (0.288) +5% shrink (0.144) = 3.312 -> 3.5 at 0.5 steps
    const r = estimateGarment({ garment: 'SAREE_BLOUSE', widthInches: 44, size: 'XL', quantity: 3, qtyStep: 0.5, allowances: { patternMatch: true, shrinkage: true } });
    expect(r.rawMetres).toBeCloseTo(3.312, 3);
    expect(r.metres).toBe(3.5);
    expect(estimateGarment({ garment: 'SAREE_BLOUSE', widthInches: 44, size: 'XL', quantity: 3, qtyStep: 0.25, allowances: { patternMatch: true, shrinkage: true } }).metres).toBe(3.5);
    expect(estimateGarment({ garment: 'SAREE_BLOUSE', widthInches: 44, qtyStep: 1 }).metres).toBe(1);
  });

  it('never rounds an exact multiple up by floating-point error', () => {
    expect(estimateGarment({ garment: 'SHIRT_FULL', widthInches: 58, quantity: 5, qtyStep: 0.5 }).metres).toBe(8); // 1.6 × 5 = 8.000000000000002
  });

  it('rejects invalid input', () => {
    expect(() => estimateGarment({ garment: 'KURTA', widthInches: 0 })).toThrow();
    expect(() => estimateGarment({ garment: 'KURTA', widthInches: 44, quantity: 0 })).toThrow();
  });
});

describe('metre calculator: curtains and cushions', () => {
  it('computes panels with 2x fullness and hem allowance', () => {
    // 54" fabric -> (54-4)*2.54 = 127 cm usable; 150 cm window × 2 = 300 cm -> 3 panels; cut 2.1 + 0.3 = 2.4 m -> 7.2 m -> 7.5
    const r = estimateCurtains({ windowWidthCm: 150, dropCm: 210, widthInches: 54 });
    expect(r.panels).toBe(3);
    expect(r.rawMetres).toBeCloseTo(7.2, 5);
    expect(r.metres).toBe(7.5);
  });

  it('always uses at least two panels per window', () => {
    expect(estimateCurtains({ windowWidthCm: 40, dropCm: 100, widthInches: 58 }).panels).toBe(2);
  });

  it('nests cushion panels across the width', () => {
    // 44" = 111.76 cm; 40+4 = 44 cm pieces -> 2 per row; 4 covers = 8 panels = 4 rows × 44 cm = 1.76 m -> 2.0
    const r = estimateCushions({ sizeCm: 40, count: 4, widthInches: 44 });
    expect(r.rawMetres).toBeCloseTo(1.76, 5);
    expect(r.metres).toBe(2);
  });
});

describe('fabric passport helpers', () => {
  it('classifies GSM into weight bands', () => {
    expect(gsmBand(40)!.label).toBe('Sheer');
    expect(gsmBand(90)!.label).toBe('Light');
    expect(gsmBand(220)!.label).toBe('Medium');
    expect(gsmBand(400)!.label).toBe('Very heavy');
    expect(gsmBand(null)).toBeNull();
  });

  it('applies the best qualifying wholesale tier', () => {
    const tiers = [{ minQuantity: 50, unitPrice: 86 }, { minQuantity: 25, unitPrice: 92 }];
    expect(unitPriceFor(100, tiers, 10)).toBe(100);
    expect(unitPriceFor(100, tiers, 25)).toBe(92);
    expect(unitPriceFor(100, tiers, 75)).toBe(86);
  });
});

describe('product query contract', () => {
  it('normalises list params and rejects unknown values', () => {
    const q = productQuerySchema.parse({ material: 'cotton, silk', colour: ['blue'], seller: 'Ganga,bad slug!', page: '2' });
    expect(q).toMatchObject({ material: ['COTTON', 'SILK'], colour: ['BLUE'], seller: ['ganga'], page: 2, pageSize: 24 });
    expect(productQuerySchema.safeParse({ material: 'plastic' }).success).toBe(false);
    expect(productQuerySchema.safeParse({ pageSize: '100' }).success).toBe(false);
  });
});

describe('product page: initial colour', () => {
  const v = (id: string, available: number, moq = 20) => ({ id, available, moq });
  it('skips colours that cannot be ordered at their minimum', () => {
    expect(initialVariant([v('charcoal', 0), v('ivory', 5), v('indigo', 120)], null)?.id).toBe('indigo');
  });
  it('keeps the shopper’s choice even when it is out of stock', () => {
    expect(initialVariant([v('charcoal', 0), v('indigo', 120)], 'charcoal')?.id).toBe('charcoal');
  });
  it('falls back to the first colour when none can be ordered', () => {
    expect(initialVariant([v('charcoal', 0), v('ivory', 5)], null)?.id).toBe('charcoal');
  });
});

describe('garment sizes', () => {
  const v = (id: string, colourName: string, sizeLabel: string | null) => ({ id, colourName, sizeLabel });
  it('orders sizes the way shops do, unknown labels last', () => {
    expect(sortSizes(['XL', 'S', 'Free size', 'M', '3XL', 'XS'])).toEqual(['XS', 'S', 'M', 'XL', '3XL', 'Free size']);
    expect(sortSizes(['40', '36', '38'])).toEqual(['36', '38', '40']);
  });
  it('groups variants into colours, then sizes within a colour', () => {
    const c = variantChoices([v('1', 'Maroon', 'L'), v('2', 'Maroon', 'S'), v('3', 'Navy', 'M'), v('4', 'Maroon', 'M')]);
    expect(c.sized).toBe(true);
    expect(c.colours.map((x) => x.colourName)).toEqual(['Maroon', 'Navy']);
    expect(c.sizesFor('Maroon').map((x) => x.sizeLabel)).toEqual(['S', 'M', 'L']);
  });
  it('treats unsized products (fabric, sarees) as colours only', () => {
    const c = variantChoices([v('1', 'Ivory', null), v('2', 'Rust', null)]);
    expect(c.sized).toBe(false);
    expect(c.colours).toHaveLength(2);
    expect(c.sizesFor('Ivory')).toEqual([]);
  });
});
