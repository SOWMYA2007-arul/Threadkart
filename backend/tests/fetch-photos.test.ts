import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fetchPhotos, photoJobs, type Credits } from '../scripts/fetch-photos.js';

const KEY = 'test-key'; // pragma: allowlist secret

const catalogue = {
  categories: [],
  products: [
    { name: 'Banarasi Silk Saree', category: 'sarees', variants: [{ colourFamily: 'PINK', image: 'saree-pink.jpg' }, { colourFamily: 'PINK', image: null }, { colourFamily: 'RED', image: 'saree-red.jpg' }] },
    { name: 'Printed Cotton Nighty', category: 'nighties', variants: [{ colourFamily: 'BLUE', image: 'nighty-blue.jpg' }] },
    { name: 'Mulmul Cotton', category: 'cotton', variants: [{ colourFamily: 'WHITE', image: 'mulmul-white.jpg' }] }, // fabric: stays an illustration
  ],
};

/** A pretend Pexels: search returns three photos; images are tiny JPEGs. */
function fakePexels(opts: { rateLimitAfter?: number } = {}) {
  const calls: string[] = [];
  let searches = 0;
  const fn = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    if (url.hostname === 'api.pexels.com') {
      expect((init?.headers as Record<string, string>).Authorization).toBe(KEY);
      if (opts.rateLimitAfter !== undefined && searches >= opts.rateLimitAfter) return new Response('', { status: 429 });
      searches++;
      const q = url.searchParams.get('query')!;
      const base = q.includes('saree') ? 100 : 200;
      const photos = [0, 1, 2].map((i) => ({ id: base + i, url: `https://www.pexels.com/photo/${base + i}/`, photographer: `Photographer ${base + i}`, photographer_url: 'https://www.pexels.com/@someone', src: { original: `https://images.pexels.com/photos/${base + i}/pexels-photo.jpeg` } }));
      return Response.json({ photos });
    }
    if (url.hostname === 'images.pexels.com') return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
    throw new Error(`unexpected host ${url.hostname}`);
  }) as typeof fetch;
  return { fn, calls };
}

describe('photos:fetch (stock photos for the sample garments)', () => {
  it('plans one photo per garment colour image and leaves fabrics alone', () => {
    expect(photoJobs(catalogue).map((j) => [j.file, j.query, j.colour])).toEqual([
      ['saree-pink.jpg', 'indian saree woman', 'pink'],
      ['saree-red.jpg', 'indian saree woman', 'red'],
      ['nighty-blue.jpg', 'nightgown woman', 'blue'],
    ]);
  });

  it('downloads distinct photos with credits, then keeps them on the next run', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'tk-photos-'));
    const { fn, calls } = fakePexels();
    const first = await fetchPhotos({ apiKey: KEY, catalogue, outDir, fetch: fn, log: () => {} });
    expect(first).toMatchObject({ downloaded: 3, kept: 0, missing: [] });
    const credits = JSON.parse(readFileSync(join(outDir, 'CREDITS.json'), 'utf8')) as Credits;
    expect(new Set(Object.values(credits).map((c) => c.id)).size).toBe(3); // never the same photo twice
    expect(credits['saree-pink.jpg']).toMatchObject({ photographer: 'Photographer 100', width: 800, height: 1000 });
    expect(existsSync(join(outDir, 'mulmul-white.jpg'))).toBe(false);
    const img = calls.find((c) => c.includes('images.pexels.com'))!;
    expect(new URL(img).searchParams.get('fit')).toBe('crop');
    expect(calls.some((c) => c.includes('color=pink') && c.includes('orientation=portrait'))).toBe(true);

    const again = await fetchPhotos({ apiKey: KEY, catalogue, outDir, fetch: fakePexels().fn, log: () => {} });
    expect(again).toMatchObject({ downloaded: 0, kept: 3 });
  });

  it('stops politely at the rate limit and keeps what it has', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'tk-photos-'));
    const logs: string[] = [];
    const out = await fetchPhotos({ apiKey: KEY, catalogue, outDir, fetch: fakePexels({ rateLimitAfter: 2 }).fn, log: (m) => logs.push(m) });
    expect(out.downloaded).toBe(2);
    expect(logs.join('\n')).toMatch(/rate limit/);
  });

  it('refuses image URLs that are not on Pexels', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'tk-photos-'));
    const evil = (async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.hostname === 'api.pexels.com') return Response.json({ photos: [{ id: 1, url: 'x', photographer: 'x', photographer_url: 'x', src: { original: 'https://evil.example.com/a.jpg' } }] });
      throw new Error(`fetched ${url.hostname}`);
    }) as typeof fetch;
    const out = await fetchPhotos({ apiKey: KEY, catalogue: { categories: [], products: [catalogue.products[1]!] }, outDir, fetch: evil, log: () => {} });
    expect(out).toMatchObject({ downloaded: 0, missing: ['nighty-blue.jpg'] });
  });
});

describe('photos:fetch without a key (Openverse, Creative Commons)', () => {
  it('asks only for licences that allow commercial use and changes, downloads thumbnails, and records the licence', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'tk-photos-'));
    const calls: string[] = [];
    const ov = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(url.toString());
      expect(url.hostname).toBe('api.openverse.org'); // never any other host
      expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBeUndefined();
      if (url.pathname === '/v1/images/') {
        const base = url.searchParams.get('q')!.includes('saree') ? 'a' : 'b';
        return Response.json({ results: [0, 1, 2].map((i) => ({
          id: `${base}${i}aaaaaaa-0000-4000-8000-000000000000`.slice(0, 36), creator: `Creator ${base}${i}`, creator_url: null,
          foreign_landing_url: `https://www.flickr.com/photos/x/${base}${i}`, license: 'by-sa', license_version: '2.0', width: 1200, height: 1600,
        })) });
      }
      if (url.pathname.endsWith('/thumb/')) return new Response(new Uint8Array([0xff, 0xd8, 0xff, 1]), { headers: { 'content-type': 'image/jpeg' } });
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch;
    const out = await fetchPhotos({ catalogue, outDir, fetch: ov, log: () => {} });
    expect(out).toMatchObject({ source: 'Openverse', downloaded: 3, missing: [] });
    const search = new URL(calls.find((c) => c.includes('/v1/images/?'))!);
    expect(search.searchParams.get('license_type')).toBe('commercial,modification');
    expect(search.searchParams.get('q')).toBe('pink indian saree woman');
    const credits = JSON.parse(readFileSync(join(outDir, 'CREDITS.json'), 'utf8')) as Credits;
    expect(credits['saree-pink.jpg']).toMatchObject({ source: 'Openverse', license: 'CC BY-SA 2.0', photographer: 'Creator a0', width: 600, height: 800 });
    expect(new Set(Object.values(credits).map((c) => c.id)).size).toBe(3);
  });
});
