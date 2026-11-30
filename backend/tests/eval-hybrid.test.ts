import { describe, expect, it } from 'vitest';
import { isRelevant, score, type ProductFacts } from '../scripts/eval-hybrid-search.js';

const p = (id: string, over: Partial<ProductFacts> = {}): ProductFacts => ({ id, name: 'Floral Cotton Dress', category: 'dresses', parentCategory: 'womens-western', pattern: 'FLORAL', colours: ['PINK'], ...over });

describe('Option 2A evaluation scoring', () => {
  it('needs every listed condition; category may match the parent', () => {
    expect(isRelevant(p('a'), { category: ['dresses'], pattern: ['FLORAL'], colour: ['PINK', 'RED'] })).toBe(true);
    expect(isRelevant(p('a'), { category: ['womens-western'] })).toBe(true);
    expect(isRelevant(p('a'), { category: ['dresses'], colour: ['BLUE'] })).toBe(false);
    expect(isRelevant(p('a'), { nameAny: ['chikankari'] })).toBe(false);
    expect(isRelevant(p('a'), { nameAny: ['FLORAL'] })).toBe(true);
  });

  it('precision@10 counts only the first 10 results and divides by 10', () => {
    const facts = new Map([p('a'), p('b', { colours: ['BLUE'] }), p('c')].map((x) => [x.id, x]));
    expect(score(['a', 'b', 'c'], facts, { colour: ['PINK'] })).toEqual({ precision: 0.2, hit1: true, relevantInTop: 2 });
    expect(score(['b', 'a'], facts, { colour: ['PINK'] }).hit1).toBe(false);
    expect(score([], facts, { colour: ['PINK'] })).toEqual({ precision: 0, hit1: false, relevantInTop: 0 });
  });
});

describe('Option 2B evaluation scoring', async () => {
  const { shares } = await import('../scripts/eval-photo-text.js');
  const facts = new Map([
    ['self', { colours: ['RED'], pattern: 'SOLID', dress: true }],
    ['a', { colours: ['BLUE', 'RED'], pattern: 'STRIPES', dress: true }],
    ['b', { colours: ['RED'], pattern: 'SOLID', dress: false }],
  ]);
  it('ignores the query product, scores the top 10 out of 10', () => {
    expect(shares(['self', 'a', 'b'], facts, { colour: 'BLUE' }, 'self')).toEqual({ wanted: 0.1, dress: 0.1 });
    expect(shares(['a', 'b'], facts, { pattern: 'STRIPES' }, 'self')).toEqual({ wanted: 0.1, dress: 0.1 });
    expect(shares(['self'], facts, { colour: 'RED' }, 'self')).toEqual({ wanted: 0, dress: 0 });
  });
});
