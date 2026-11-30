import { describe, expect, it } from 'vitest';
import { parseCsv } from '../scripts/lib/csv.js';

describe('parseCsv (evaluation scripts)', () => {
  it('reads a header row, quoted commas, escaped quotes, CRLF and a BOM', () => {
    const text = '\uFEFFquery_id,file,text_description\r\nq001,a.jpg,"indigo block print, cotton"\r\nq002,b.jpg,"the ""ajrakh"" one"\r\n\r\n';
    expect(parseCsv(text)).toEqual([
      { query_id: 'q001', file: 'a.jpg', text_description: 'indigo block print, cotton' },
      { query_id: 'q002', file: 'b.jpg', text_description: 'the "ajrakh" one' },
    ]);
  });

  it('keeps new lines inside quotes and fills missing trailing fields', () => {
    expect(parseCsv('a,b,c\n1,"x\ny"\n')).toEqual([{ a: '1', b: 'x\ny', c: '' }]);
  });

  it('returns nothing for an empty file', () => {
    expect(parseCsv('')).toEqual([]);
  });
});
