/**
 * `npm run photos:fetch`: downloads real, free-licensed photos for the sample garments.
 *
 * The sample catalogue ships with drawn illustrations. This script replaces the ready-made garment
 * images (sarees, lehengas, kurtis, dresses, t-shirts, nightwear…) with real photos:
 *
 *   npm run photos:fetch          no account needed: Creative Commons photos via Openverse
 *                                 (https://openverse.org; only licences that allow commercial use and changes)
 *   with PEXELS_API_KEY set       Pexels photos instead (better fashion photos, colour matching;
 *                                 free key at https://www.pexels.com/api/, in .env or the terminal)
 *   then: npm run demo:reset      (or npm run db:seed) so the shop uses them
 *
 * Photos are matched by garment type and colour family, so they show a similar style, not the exact
 * item; the product page says so and credits the photographer. Files go to database/seeds/photos/
 * under the same names as the illustrations (the server prefers them), with credits in CREDITS.json.
 * Already-downloaded photos are kept; run it again to fill gaps. Options: --force (replace all),
 * --limit=N (stop after N downloads). The key is read from the environment or .env and never logged or written anywhere.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface Credit {
  id: number | string;
  photographer: string;
  photographerUrl: string;
  url: string;
  width: number;
  height: number;
  /** Where it came from (shown on the product page). */
  source?: 'Pexels' | 'Openverse';
  /** Creative Commons licence for Openverse photos, e.g. "CC BY 2.0". */
  license?: string;
}
export type Credits = Record<string, Credit>;

interface CatalogueFile {
  categories: { slug: string; parent: string | null }[];
  products: { name: string; category: string; priceUnit?: string; material?: string; pattern?: string; variants: { colourFamily: string; image: string | null }[] }[];
}

/** What to search Pexels for, per garment category. */
export const GARMENT_QUERY: Record<string, string> = {
  sarees: 'indian saree woman',
  'lehenga-cholis': 'lehenga choli',
  'salwar-suits': 'salwar kameez',
  'anarkali-suits': 'anarkali dress',
  kurtis: 'kurti woman',
  blouses: 'saree blouse',
  dupattas: 'dupatta',
  dresses: 'woman dress fashion',
  tops: 'crop top woman',
  'co-ord-sets': 'woman matching set outfit',
  'mens-kurtas': 'man kurta',
  tshirts: 't-shirt model',
  nighties: 'nightgown woman',
  'night-suits': 'pajama set woman',
  'saree-materials': 'indian saree',
  'dress-materials': 'salwar suit fabric',
};

const FABRIC_PATTERN: Record<string, string> = {
  SOLID: '', FLORAL: 'floral print', ETHNIC: 'block print', EMBROIDERED: 'embroidered', GEOMETRIC: 'geometric print',
  STRIPES: 'striped', CHECKS: 'checked', ABSTRACT: 'abstract print', POLKA: 'polka dot', PAISLEY: 'paisley',
};
const FABRIC_MATERIAL: Record<string, string> = { COTTON: 'cotton', SILK: 'silk', LINEN: 'linen', POLYESTER: 'georgette', VISCOSE: 'rayon', WOOL: 'wool' };

/** What to search for a fabric sold by the metre, e.g. "floral print cotton fabric". */
export function fabricQuery(p: { pattern?: string; material?: string }): string {
  return [FABRIC_PATTERN[p.pattern ?? ''] ?? '', FABRIC_MATERIAL[p.material ?? ''] ?? '', 'fabric'].filter(Boolean).join(' ');
}

/** Pexels' colour filter names for our colour families. */
export const PEXELS_COLOUR: Record<string, string> = {
  RED: 'red', ORANGE: 'orange', YELLOW: 'yellow', GOLD: 'yellow', GREEN: 'green', BLUE: 'blue',
  PURPLE: 'violet', PINK: 'pink', BROWN: 'brown', BLACK: 'black', GREY: 'gray', WHITE: 'white',
};

export interface PhotoJob { file: string; product: string; query: string; colour: string | undefined }

/** One job per colour image: ready-made garments, plus (with `fabrics`) fabrics by the metre. */
export function photoJobs(cat: CatalogueFile, fabrics = false): PhotoJob[] {
  const jobs: PhotoJob[] = [];
  for (const p of cat.products) {
    const query = GARMENT_QUERY[p.category] ?? (fabrics && p.priceUnit === 'METRE' ? fabricQuery(p) : undefined);
    if (!query) continue;
    for (const v of p.variants) {
      if (v.image) jobs.push({ file: v.image, product: p.name, query, colour: PEXELS_COLOUR[v.colourFamily] });
    }
  }
  return jobs;
}

const PEXELS_API = 'https://api.pexels.com/v1/search';
const PEXELS_IMAGES = 'images.pexels.com';
const OPENVERSE = 'api.openverse.org';
const MAX_BYTES = 6 * 1024 * 1024;
/** Portrait 4:5 at 800 px wide: enough for the 1000 px product view, small enough to keep the repo light. */
const W = 800;
const H = 1000;

class RateLimited extends Error {}

/** A photo we could use, whatever the provider. */
interface Candidate { key: string; page: string; photographer: string; photographerUrl: string; download: URL; width: number; height: number; license?: string }

interface OpenverseImage { id: string; creator: string | null; creator_url: string | null; foreign_landing_url: string; license: string; license_version: string | null; width: number | null; height: number | null }

export async function fetchPhotos(opts: {
  /** Pexels key (better photos, colour filter). Without one, free Creative Commons photos from Openverse are used. */
  apiKey?: string;
  catalogue: CatalogueFile;
  outDir: string;
  force?: boolean;
  limit?: number;
  /** Also fabrics by the metre (default: ready-made garments only). */
  fabrics?: boolean;
  fetch?: typeof fetch;
  log?: (msg: string) => void;
}): Promise<{ downloaded: number; kept: number; missing: string[]; source: 'Pexels' | 'Openverse' }> {
  const f = opts.fetch ?? fetch;
  const log = opts.log ?? console.log;
  const source: 'Pexels' | 'Openverse' = opts.apiKey ? 'Pexels' : 'Openverse';
  mkdirSync(opts.outDir, { recursive: true });
  const creditsFile = resolve(opts.outDir, 'CREDITS.json');
  const credits: Credits = existsSync(creditsFile) ? (JSON.parse(readFileSync(creditsFile, 'utf8')) as Credits) : {};
  const used = new Set(Object.values(credits).map((c) => `${c.source ?? 'Pexels'}:${c.id}`));
  const searches = new Map<string, Candidate[]>();
  let downloaded = 0;
  let kept = 0;
  const missing: string[] = [];

  async function searchPexels(query: string, colour: string | undefined): Promise<Candidate[]> {
    const url = new URL(PEXELS_API);
    url.searchParams.set('query', query);
    url.searchParams.set('per_page', '40');
    url.searchParams.set('orientation', 'portrait');
    if (colour) url.searchParams.set('color', colour);
    const r = await f(url, { headers: { Authorization: opts.apiKey! } });
    if (r.status === 429) throw new RateLimited();
    if (r.status === 401 || r.status === 403) throw new Error('Pexels refused the API key. Check PEXELS_API_KEY (https://www.pexels.com/api/), or remove it to use free Openverse photos.');
    if (!r.ok) throw new Error(`Pexels search failed: HTTP ${r.status}`);
    const photos = ((await r.json()) as { photos?: { id: number; url: string; photographer: string; photographer_url: string; src: { original: string } }[] }).photos ?? [];
    return photos.flatMap((p) => {
      const d = new URL(p.src.original);
      if (d.protocol !== 'https:' || d.hostname !== PEXELS_IMAGES) return [];
      d.search = new URLSearchParams({ auto: 'compress', cs: 'tinysrgb', fit: 'crop', w: String(W), h: String(H) }).toString();
      return [{ key: `Pexels:${p.id}`, page: p.url, photographer: p.photographer, photographerUrl: p.photographer_url, download: d, width: W, height: H }];
    });
  }

  async function searchOpenverse(query: string, colour: string | undefined): Promise<Candidate[]> {
    const url = new URL(`https://${OPENVERSE}/v1/images/`);
    url.searchParams.set('q', colour ? `${colour} ${query}` : query);
    url.searchParams.set('license_type', 'commercial,modification'); // no "non-commercial" or "no derivatives" licences
    url.searchParams.set('page_size', '20');
    url.searchParams.set('mature', 'false');
    const r = await f(url, { headers: { 'User-Agent': 'ThreadKart-demo-photos/1 (student portfolio project)' } });
    if (r.status === 429) throw new RateLimited();
    if (!r.ok) throw new Error(`Openverse search failed: HTTP ${r.status}`);
    const results = ((await r.json()) as { results?: OpenverseImage[] }).results ?? [];
    return results.flatMap((p) => {
      if (!/^[0-9a-f-]{36}$/i.test(p.id)) return [];
      const w = Math.min(600, p.width ?? 600);
      const h = p.width && p.height ? Math.round((p.height * w) / p.width) : 600;
      return [{
        key: `Openverse:${p.id}`, page: p.foreign_landing_url, photographer: p.creator?.trim() || 'an unknown photographer',
        photographerUrl: p.creator_url ?? p.foreign_landing_url, download: new URL(`https://${OPENVERSE}/v1/images/${p.id}/thumb/`),
        width: w, height: h, license: `CC ${p.license.toUpperCase()}${p.license_version ? ` ${p.license_version}` : ''}`.replace('CC CC0', 'CC0').replace('CC PDM', 'Public domain'),
      }];
    });
  }

  async function search(query: string, colour: string | undefined): Promise<Candidate[]> {
    const k = `${query}|${colour ?? ''}`;
    if (!searches.has(k)) searches.set(k, await (opts.apiKey ? searchPexels(query, colour) : searchOpenverse(query, colour)));
    return searches.get(k)!;
  }

  try {
    for (const job of photoJobs(opts.catalogue, opts.fabrics)) {
      const target = resolve(opts.outDir, job.file);
      if (!opts.force && existsSync(target) && credits[job.file]) {
        kept++;
        continue;
      }
      if (opts.limit !== undefined && downloaded >= opts.limit) break;
      // the colour search first; if every match is already used, any photo of that garment
      let photo: Candidate | undefined;
      for (const colour of job.colour ? [job.colour, undefined] : [undefined]) {
        photo = (await search(job.query, colour)).find((p) => !used.has(p.key));
        if (photo) break;
      }
      if (!photo) {
        missing.push(job.file);
        continue;
      }
      const img = await f(photo.download);
      if (img.status === 429) throw new RateLimited();
      const type = img.headers.get('content-type') ?? '';
      const bytes = Buffer.from(await img.arrayBuffer());
      if (!img.ok || !/^image\/(jpeg|png|webp)/.test(type) || bytes.length > MAX_BYTES || bytes.length < 1) {
        used.add(photo.key); // skip it next time
        missing.push(job.file);
        continue;
      }
      writeFileSync(target, bytes);
      used.add(photo.key);
      credits[job.file] = {
        id: photo.key.split(':')[1]!, photographer: photo.photographer, photographerUrl: photo.photographerUrl, url: photo.page,
        width: photo.width, height: photo.height, source, ...(photo.license ? { license: photo.license } : {}),
      };
      writeFileSync(creditsFile, `${JSON.stringify(credits, null, 2)}\n`);
      downloaded++;
      log(`  ${job.file}  ←  photo by ${photo.photographer}${photo.license ? ` (${photo.license})` : ''}`);
    }
  } catch (err) {
    if (!(err instanceof RateLimited)) throw err;
    log(source === 'Pexels'
      ? 'Pexels rate limit reached (200 searches an hour). Photos so far are saved; run the command again later to fill the rest.'
      : 'Openverse asked us to slow down. Photos so far are saved; run the command again in a while (or add a free PEXELS_API_KEY) to fill the rest.');
  }
  return { downloaded, kept, missing, source };
}

/** Fetches photos for the sample catalogue into database/seeds/photos (used by the CLI and by demo:reset). */
export async function fetchSamplePhotos(argv: string[] = [], log: (m: string) => void = console.log) {
  const rootEnv = resolve(import.meta.dirname, '../../.env');
  if (!process.env.PEXELS_API_KEY && existsSync(rootEnv)) process.loadEnvFile(rootEnv); // also accept it from .env
  const apiKey = process.env.PEXELS_API_KEY?.trim() || undefined;
  log(apiKey ? 'photos: using Pexels (your API key).' : 'photos: no PEXELS_API_KEY set, so using free Creative Commons photos from Openverse (https://openverse.org). For better fashion photos, add a free Pexels key.');
  const seeds = [resolve(import.meta.dirname, '../../database/seeds'), resolve(import.meta.dirname, '../../../database/seeds')].find((d) => existsSync(d))!;
  const limitArg = argv.find((a) => a.startsWith('--limit='));
  const out = await fetchPhotos({
    apiKey,
    catalogue: JSON.parse(readFileSync(resolve(seeds, 'catalogue.json'), 'utf8')) as CatalogueFile,
    outDir: resolve(seeds, 'photos'),
    force: argv.includes('--force'),
    fabrics: !argv.includes('--garments-only'),
    limit: limitArg ? Number(limitArg.split('=')[1]) : undefined,
    log,
  });
  log(`photos (${out.source}): ${out.downloaded} downloaded, ${out.kept} already there${out.missing.length ? `, ${out.missing.length} without a match (they keep the illustration)` : ''}.`);
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  await fetchSamplePhotos(process.argv.slice(2));
  console.log('Now run `npm run demo:reset` (or `npm run db:seed`) so the shop uses them.');
}
