import { createServer, type IncomingMessage, type Server } from 'node:http';
import { resolve } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { seed } from '../scripts/seed.js';
import { app } from './helpers.js';

/**
 * Option 2B: words added to a photo search ("in blue", "not black").
 * The Python service is an HTTP stub; it echoes chosen product ids and a parsed `text` block, so this
 * checks the Node side: the text is forwarded, a typed colour is a requirement (relaxed with a flag when
 * nothing matches), excluded colours are dropped, and the raw words are not stored.
 */
const fx = (f: string) => resolve(import.meta.dirname, 'fixtures', f);
let server: Server | null = null;
let reply: () => unknown = () => ({});
const calls: { path: string; body: Buffer }[] = [];
const read = (req: IncomingMessage) => new Promise<Buffer>((ok) => { const c: Buffer[] = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await read(req);
    if (req.url === '/v1/image-search/status') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"indexedImages":100000}');
    calls.push({ path: req.url ?? '', body });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply()));
  });
  await new Promise<void>((ok) => server!.listen(18765, '127.0.0.1', ok));
});
afterAll(() => new Promise<void>((ok) => (server ? server.close(() => ok()) : ok())));
beforeEach(async () => {
  calls.length = 0;
  await seed({ syntheticEvents: false });
});

type Text = { applied: boolean; weight: number; colours: string[]; patterns: string[]; excludeColours: string[]; excludePatterns: string[] };
const aiBody = (ids: string[], text: Partial<Text> | null) => ({
  model: 'clip-vit-b-32-laion2b', degraded: false, lowConfidence: false, tookMs: 5,
  results: ids.map((productId, i) => ({ productId, imageId: productId, score: 0.9 - i / 100 })),
  queryColours: [{ hex: '#B0182B', share: 0.6, family: 'RED', lab: [40, 60, 30] }],
  text: text && { applied: true, weight: 1, colours: [], patterns: [], excludeColours: [], excludePatterns: [], ...text },
});

/** Active products with their colour families, in a stable order. */
async function products(): Promise<{ id: string; families: string[] }[]> {
  const { rows } = await pool.query(
    `SELECT p.id, array_agg(DISTINCT v.colour_family) AS families FROM products p JOIN product_variants v ON v.product_id = p.id AND v.is_active
      WHERE p.status = 'ACTIVE' AND v.colour_family IS NOT NULL GROUP BY p.id ORDER BY p.id LIMIT 60`,
  );
  return rows;
}
const search = (text?: string) => {
  const r = request(app).post('/api/v1/ai/image-search');
  return (text === undefined ? r : r.field('text', text)).attach('file', fx('fabric.png'));
};
const ids = (res: request.Response) => (res.body.results as { product: { id: string } }[]).map((r) => r.product.id);

describe('photo + text search', () => {
  it('forwards the words, keeps only products in the typed colour, in rank order, and stores no raw text', async () => {
    const all = await products();
    const blue = all.filter((p) => p.families.includes('BLUE')).map((p) => p.id);
    const other = all.filter((p) => !p.families.includes('BLUE')).map((p) => p.id);
    expect(blue.length).toBeGreaterThan(1);
    const order = [other[0]!, blue[0]!, other[1]!, blue[1]!];
    reply = () => aiBody(order, { colours: ['BLUE'] });
    const res = await search('in navy blue').expect(200);
    expect(ids(res)).toEqual([blue[0], blue[1]]);
    expect(res.body.text).toEqual({ applied: true, colours: ['BLUE'], patterns: [], excludeColours: [], excludePatterns: [], colourRelaxed: false });
    expect(calls[0]!.body.includes(Buffer.from('name="text"'))).toBe(true);
    expect(calls[0]!.body.includes(Buffer.from('in navy blue'))).toBe(true);

    const ev = await pool.query(`SELECT raw_query, filters FROM search_events WHERE search_type = 'IMAGE'`);
    expect(ev.rows).toHaveLength(1);
    expect(ev.rows[0].raw_query).toBeNull();
    expect(ev.rows[0].filters).toMatchObject({ text: { colours: ['BLUE'], patterns: [], applied: true } });
    expect(JSON.stringify(ev.rows[0].filters)).not.toContain('navy');
  });

  it('shows the closest looks, flagged, when nothing similar has the typed colour', async () => {
    const all = await products();
    const notGold = all.filter((p) => !p.families.includes('GOLD')).slice(0, 3).map((p) => p.id);
    reply = () => aiBody(notGold, { colours: ['GOLD'] });
    const res = await search('in gold').expect(200);
    expect(new Set(ids(res))).toEqual(new Set(notGold)); // the same products (re-ranking may reorder near-ties)
    expect(res.body.text.colourRelaxed).toBe(true);
  });

  it('drops products whose only colours were excluded', async () => {
    const all = await products();
    const single = all.find((p) => p.families.length === 1)!;
    const family = single.families[0]!;
    const mixed = all.find((p) => p.families.includes(family) && p.families.length > 1);
    const others = all.filter((p) => !p.families.includes(family)).slice(0, 2).map((p) => p.id);
    const order = [single.id, ...(mixed ? [mixed.id] : []), ...others];
    reply = () => aiBody(order, { applied: false, excludeColours: [family] });
    const res = await search(`not ${family.toLowerCase()}`).expect(200);
    expect(ids(res)).not.toContain(single.id);
    if (mixed) expect(ids(res)).toContain(mixed.id); // also comes in other colours: kept
    expect(ids(res)).toEqual(expect.arrayContaining(others));
    expect(res.body.text).toMatchObject({ applied: false, excludeColours: [family] });
  });

  it('drops products labelled with an excluded pattern ("without checks")', async () => {
    const { rows } = await pool.query<{ id: string; pattern: string }>(`SELECT id, pattern FROM products WHERE status = 'ACTIVE' ORDER BY id LIMIT 40`);
    const pattern = rows[0]!.pattern;
    const same = rows.filter((r) => r.pattern === pattern).map((r) => r.id);
    const other = rows.filter((r) => r.pattern !== pattern).slice(0, 3).map((r) => r.id);
    reply = () => aiBody([...same.slice(0, 2), ...other], { applied: true, excludePatterns: [pattern] });
    const res = await search(`without ${pattern.toLowerCase()}`).expect(200);
    expect(new Set(ids(res))).toEqual(new Set(other)); // the excluded pattern is gone (2C may reorder near-ties)
    expect(res.body.text.excludePatterns).toEqual([pattern]);
  });

  it('without words the search is unchanged and sends no text', async () => {
    const all = await products();
    reply = () => aiBody(all.slice(0, 3).map((p) => p.id), null);
    const res = await search().expect(200);
    expect(new Set(ids(res))).toEqual(new Set(all.slice(0, 3).map((p) => p.id))); // same products (2C may reorder near-ties by colour)
    expect(res.body.text).toBeNull();
    expect(calls[0]!.body.includes(Buffer.from('name="text"'))).toBe(false);
    reply = () => aiBody(all.slice(0, 3).map((p) => p.id), null);
    await search('   ').expect(200);
    expect(calls[1]!.body.includes(Buffer.from('name="text"'))).toBe(false); // blank words are not sent
  });

  it('re-ranks photo matches by the pattern asked for and explains why (Option 2C)', async () => {
    // Products without red, so the stub photo's red palette treats them all alike and only the pattern decides.
    const { rows } = await pool.query<{ id: string; pattern: string }>(
      `SELECT p.id, p.pattern FROM products p WHERE p.status = 'ACTIVE'
          AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.colour_family = 'RED') ORDER BY p.id LIMIT 80`,
    );
    const striped = rows.find((r) => r.pattern === 'STRIPES');
    const plain = rows.filter((r) => r.pattern !== 'STRIPES').slice(0, 2).map((r) => r.id);
    expect(striped).toBeDefined();
    // The striped product is a near-tie third visually (0.9, 0.89, 0.88): asking for stripes lifts it to the top.
    reply = () => aiBody([...plain, striped!.id], { patterns: ['STRIPES'] });
    const res = await search('with stripes').expect(200);
    expect(ids(res)[0]).toBe(striped!.id);
    expect(res.body.results[0].reasons).toContain('Stripes');
  });

  it('with a typed colour, shows the product in that colour when the best-matching photo is another colour (Option 2D)', async () => {
    const { rows } = await pool.query<{ product_id: string; other_image: string; blue_url: string }>(
      `SELECT pi.product_id,
              (array_agg(pi.id::text) FILTER (WHERE v.colour_family <> 'BLUE'))[1] AS other_image,
              (array_agg(pi.url ORDER BY pi.sort_order, pi.id) FILTER (WHERE v.colour_family = 'BLUE'))[1] AS blue_url
         FROM product_images pi JOIN product_variants v ON v.id = pi.variant_id JOIN products p ON p.id = pi.product_id
        WHERE p.status = 'ACTIVE' AND v.is_active GROUP BY pi.product_id
       HAVING bool_or(v.colour_family = 'BLUE') AND bool_or(v.colour_family <> 'BLUE') LIMIT 1`,
    );
    const p = rows[0]!;
    reply = () => ({ ...aiBody([p.product_id], { colours: ['BLUE'] }), results: [{ productId: p.product_id, imageId: p.other_image, score: 0.9 }] });
    const res = await search('in blue').expect(200);
    expect(res.body.results[0].matchedImage).toBe(p.blue_url);
  });

  it('rejects an over-long description without calling the AI service', async () => {
    const res = await search('x'.repeat(201));
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});
