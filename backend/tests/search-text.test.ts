import { describe, expect, it } from 'vitest';
import { buildTsQuery } from '../src/modules/catalogue/search-text.js';

describe('search synonyms for garments (Indian spellings)', () => {
  it.each([
    ['kurties', 'kurti'],
    ['kurthi', 'kurti'],
    ['chudithaar', 'churidar'],
    ['chudidar suit', 'churidar'],
    ['lengha', 'lehenga'],
    ['choly', 'choli'],
    ['tshirt', 't-shirt'],
    ['nightie', 'nighty'],
    ['dupata', 'dupatta'],
    ['shalwar', 'salwar'],
  ])('"%s" also searches for %s', (q, expected) => {
    expect(buildTsQuery(q, 'strict')).toContain(expected);
  });

  it('keeps the word the shopper typed as well as the synonym', () => {
    expect(buildTsQuery('lengha', 'strict')).toBe('(lengha | lehenga)');
  });
});
