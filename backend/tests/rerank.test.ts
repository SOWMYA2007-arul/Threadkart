import { describe, expect, it } from 'vitest';
import { components, PHOTO_WEIGHTS, rankBase, rerank, RERANK_TOP, scoreBase, TEXT_WEIGHTS, type Facts, type Wanted } from '../src/modules/catalogue/rerank.js';

const none: Wanted = { colours: [], patterns: [], garments: [], fabric: false };
const f = (category: string, parentCategory: string | null, families: string[], pattern = 'SOLID'): Facts => ({ category, parentCategory, families, pattern });

describe('re-ranking components', () => {
  it('matches the kind of garment by category or parent category', () => {
    const want = { ...none, garments: ['KURTA'] };
    expect(components(f('kurtis', 'womens-ethnic', ['GREEN']), want)).toMatchObject({ garment: 1, reasons: ['Kurta'] });
    expect(components(f('mens-kurtas', 'mens-wear', ['GREEN']), want).garment).toBe(1);
    expect(components(f('salwar-suits', 'womens-ethnic', ['GREEN']), want).garment).toBe(0);
    expect(components(f('nighties', 'nightwear', []), { ...none, garments: ['NIGHTWEAR'] }).garment).toBe(1);
    expect(components(f('shirting', 'shirting-suiting', []), { ...none, garments: ['SHIRT'] }).garment).toBe(1); // shirting fabric for "shirt"
  });

  it('for a cloth request prefers fabrics over ready-made garments', () => {
    const want = { ...none, fabric: true };
    expect(components(f('prints-block', 'printed-fabrics', ['BLUE']), want)).toMatchObject({ garment: 1, reasons: ['Fabric'] });
    expect(components(f('silk-banarasi', 'silk', []), want).garment).toBe(1);
    expect(components(f('dresses', 'womens-western', ['BLUE']), want).garment).toBe(0);
  });

  it('scores a typed colour as yes/no, otherwise the share of the photo palette the product covers', () => {
    expect(components(f('dresses', null, ['BLUE', 'WHITE']), { ...none, colours: ['BLUE'] })).toMatchObject({ colour: 1, reasons: ['Blue'] });
    expect(components(f('dresses', null, ['RED']), { ...none, colours: ['BLUE'] }).colour).toBe(0);
    const palette = [{ family: 'GREEN', share: 0.6 }, { family: 'WHITE', share: 0.4 }];
    expect(components(f('dresses', null, ['GREEN']), none, palette)).toMatchObject({ colour: 0.6, reasons: ['Similar colours'] });
    expect(components(f('dresses', null, ['WHITE']), none, palette)).toMatchObject({ colour: 0.4, reasons: [] });
    expect(components(f('dresses', null, ['GREEN']), none).colour).toBeNull(); // nothing to compare with
  });

  it('gives another print half credit for a print pattern, and nothing applies without words', () => {
    expect(components(f('dresses', null, [], 'PAISLEY'), { ...none, patterns: ['FLORAL'] }).pattern).toBe(0.5);
    expect(components(f('dresses', null, [], 'STRIPES'), { ...none, patterns: ['STRIPES'] })).toMatchObject({ pattern: 1, reasons: ['Stripes'] });
    expect(components(f('dresses', null, [], 'SOLID'), { ...none, patterns: ['STRIPES'] }).pattern).toBe(0);
    expect(components(f('dresses', null, ['RED']), none)).toEqual({ garment: null, colour: null, pattern: null, reasons: [] });
  });
});

describe('re-ranking order', () => {
  it('keeps the first-stage order exactly when the words ask for nothing it can use', () => {
    const ids = ['a', 'b', 'c', 'd'];
    const facts = new Map(ids.map((id) => [id, f('dresses', null, ['RED'])]));
    expect(rerank(ids, facts, none, TEXT_WEIGHTS, rankBase(4)).ids).toEqual(ids);
  });

  it('"green kurti": kurtis move above a green salwar suit that ranked higher', () => {
    const ids = ['kurti1', 'suit', 'fabric', 'kurti2', 'menskurta'];
    const facts = new Map([
      ['kurti1', f('kurtis', 'womens-ethnic', ['GREEN', 'PINK'])],
      ['suit', f('salwar-suits', 'womens-ethnic', ['GREEN'])],
      ['fabric', f('prints-block', 'printed-fabrics', ['GREEN'])],
      ['kurti2', f('kurtis', 'womens-ethnic', ['GREEN'])],
      ['menskurta', f('mens-kurtas', 'mens-wear', ['GREEN'])],
    ]);
    const r = rerank(ids, facts, { ...none, colours: ['GREEN'], garments: ['KURTA'] }, TEXT_WEIGHTS, rankBase(RERANK_TOP)); // as hybridSearch does
    expect(r.ids.indexOf('kurti2')).toBeLessThan(r.ids.indexOf('suit'));
    expect(r.ids.indexOf('menskurta')).toBeLessThan(r.ids.indexOf('fabric'));
    expect(r.ids[0]).toBe('kurti1');
    expect(r.reasons.get('kurti2')).toEqual(['Kurta', 'Green']);
  });

  it('photo search: colour breaks near-ties but cannot overturn a clearly better visual match', () => {
    const palette = [{ family: 'BLUE', share: 1 }];
    const facts = new Map([['x', f('dresses', null, ['RED'])], ['y', f('dresses', null, ['BLUE'])], ['z', f('dresses', null, ['BLUE'])]]);
    // x is clearly the best match visually; y and z are nearly tied, z slightly behind but blue like y.
    const near = rerank(['x', 'y', 'z'], new Map([...facts, ['y', f('dresses', null, ['RED'])]]), none, PHOTO_WEIGHTS, scoreBase([0.95, 0.80, 0.799]), palette).ids;
    expect(near).toEqual(['x', 'z', 'y']); // the blue one wins the near-tie
    const far = rerank(['x', 'y'], facts, none, PHOTO_WEIGHTS, scoreBase([0.95, 0.6]), palette).ids;
    expect(far).toEqual(['x', 'y']); // a big visual gap is kept... (y scores 0.15/0.8 from colour alone, x 0.65/0.8)
  });

  it('text search: a garment match lifts a product about 20 places, not past everything', () => {
    const ids = Array.from({ length: 40 }, (_, i) => `p${i}`);
    const facts = new Map(ids.map((id, i) => [id, f(i === 15 || i === 35 ? 'kurtis' : 'sarees', null, [])]));
    const r = rerank(ids, facts, { ...none, garments: ['KURTA'] }, TEXT_WEIGHTS, rankBase(RERANK_TOP)).ids;
    expect(r[0]).toBe('p15'); // 15 places up: lifted to the top
    expect(r.indexOf('p35')).toBeGreaterThan(5); // 35th: lifted, but not above the leading non-kurtis
    expect(r.indexOf('p35')).toBeLessThan(35);
  });

  it('only re-orders the top; the tail keeps its order', () => {
    const ids = Array.from({ length: RERANK_TOP + 5 }, (_, i) => `p${i}`);
    const facts = new Map(ids.map((id, i) => [id, f(i === RERANK_TOP + 2 ? 'kurtis' : 'dresses', null, [])]));
    const r = rerank(ids, facts, { ...none, garments: ['KURTA'] }, TEXT_WEIGHTS, rankBase(RERANK_TOP));
    expect(r.ids.slice(RERANK_TOP)).toEqual(ids.slice(RERANK_TOP)); // the kurti beyond the top isn't pulled up
    expect(new Set(r.ids)).toEqual(new Set(ids));
  });

  it('maps first-stage positions and scores to [0, 1]', () => {
    expect([0, 1, 2].map(rankBase(3))).toEqual([1, 0.5, 0]);
    expect(rankBase(1)(0)).toBe(1);
    expect([0, 1, 2].map(scoreBase([0.9, 0.8, 0.7])).map((x) => Math.round(x * 100) / 100)).toEqual([1, 0.5, 0]);
    expect(scoreBase([0.5, 0.5])(1)).toBe(1);
    expect(scoreBase([0.9, 0.88])(1)).toBeCloseTo(0.9); // a small drop stays a near-tie, even in a short list
    expect(scoreBase([0.9, 0.5])(1)).toBe(0);
  });
});
