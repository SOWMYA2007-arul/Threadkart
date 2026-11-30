/**
 * `npm run samples:stylefind -- <generated-dresses folder> [--apply | --remove] [--receipt <file>] [--price <rupees>]`
 *
 * Adds StyleFindAI's AI-generated dress images to ThreadKart as clearly labelled SAMPLE listings, so photo search
 * has dresses to find. One product per image, written from that image's own recorded details (images.csv:
 * dress_type, colour, pattern, sleeve_type, neckline, length, fabric), under one sample seller
 * ("StyleFind Sample Collection", is_sample = true, login impossible). Each listing says it is an AI-generated
 * image, not a real garment and not for sale; stock is 0, so it cannot be bought.
 *
 *   (default)   dry run: validates everything and prints what WOULD be added. Writes nothing.
 *   --apply     copies the images to backend/uploads/public/stylefind-sample/ and inserts the rows in ONE
 *               transaction (files are removed again if it fails). Refuses if the sample seller already exists.
 *   --remove    rollback: deletes only this sample seller, its products (variants, stock rows, images and their
 *               search embeddings go with them) and its image files. Refuses if any of its products was ordered.
 *
 * It never touches other sellers, products, images, prices, stock, orders or embeddings, never runs migrations
 * and never indexes. Search embeddings for the new images are a separate, explicitly approved indexing step.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { closePool, pool } from '../src/db/pool.js';
import { withTransaction } from '../src/db/tx.js';
import { hashPassword } from '../src/lib/password.js';
import { UPLOAD_ROOT } from '../src/lib/storage.js';
import { parseCsv } from './lib/csv.js';

export const SELLER_SLUG = 'stylefind-sample-collection';
export const SELLER_EMAIL = 'stylefind-samples@sample.threadkart.local';
export const FOLDER = 'stylefind-sample';
export const AI_NOTE = '(AI-generated sample image)';

/** Colour name in images.csv -> [hex, ThreadKart colour family]. */
export const COLOURS: Record<string, [string, string]> = {
  beige: ['#D8C8A8', 'BEIGE'], black: ['#151515', 'BLACK'], blue: ['#2F6FB5', 'BLUE'], 'bottle green': ['#1F5135', 'GREEN'],
  brown: ['#6B4226', 'BROWN'], burgundy: ['#6D1A2A', 'RED'], coral: ['#E8705F', 'ORANGE'], green: ['#2E8B57', 'GREEN'],
  grey: ['#8E9094', 'GREY'], lavender: ['#B9A6D6', 'PURPLE'], magenta: ['#C2187A', 'PINK'], maroon: ['#6E1F2A', 'RED'],
  mauve: ['#B784A7', 'PURPLE'], mint: ['#A8D5BA', 'GREEN'], mustard: ['#D4A017', 'YELLOW'], 'navy blue': ['#1F2A5A', 'BLUE'],
  'off white': ['#F3EFE6', 'WHITE'], olive: ['#6B6E2B', 'GREEN'], orange: ['#E8772E', 'ORANGE'], peach: ['#F4B996', 'ORANGE'],
  pink: ['#E79AB4', 'PINK'], purple: ['#6A3D8F', 'PURPLE'], red: ['#C62828', 'RED'], rose: ['#D9748A', 'PINK'],
  'royal blue': ['#2A4DB0', 'BLUE'], 'sky blue': ['#8CC4E8', 'BLUE'], teal: ['#1E7F7C', 'BLUE'], white: ['#FAFAF7', 'WHITE'],
  yellow: ['#F2D23C', 'YELLOW'],
};
/** Pattern in images.csv -> ThreadKart pattern value (the existing vocabulary; "textured" has none, so SOLID). */
export const PATTERNS: Record<string, string> = {
  abstract: 'ABSTRACT', checked: 'CHECKS', embroidered: 'EMBROIDERED', 'ethnic motifs': 'ETHNIC', floral: 'FLORAL',
  geometric: 'GEOMETRIC', paisley: 'PAISLEY', 'polka dot': 'POLKA', solid: 'SOLID', striped: 'STRIPES', textured: 'SOLID',
};
/** Fabric look in images.csv -> [material filter value, weave type]. The fibre of an AI image is not verified. */
export const FABRICS: Record<string, [string, string | null]> = {
  chiffon: ['POLYESTER', null], cotton: ['COTTON', 'PLAIN'], crepe: ['POLYESTER', null], denim: ['COTTON', 'TWILL'],
  georgette: ['POLYESTER', null], 'jersey knit': ['COTTON', 'KNIT'], linen: ['LINEN', 'PLAIN'], rayon: ['VISCOSE', 'PLAIN'],
  satin: ['POLYESTER', 'SATIN'], velvet: ['POLYESTER', null], 'wool knit': ['WOOL', 'KNIT'],
};
const SLEEVES: Record<string, string> = {
  'full sleeves': 'full sleeves', 'three-quarter': 'three-quarter sleeves', sleeveless: 'no sleeves', 'short sleeves': 'short sleeves',
};

const title = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

export interface SampleRow {
  image: string; file: string; name: string; slug: string; sku: string; description: string; material: string;
  weaveType: string | null; texture: string; pattern: string; colourName: string; colourHex: string; colourFamily: string;
  width: number; height: number;
}

/** Width and height from a JPEG's SOF marker (no image library needed). */
export function jpegSize(buf: Buffer): { width: number; height: number } | null {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1]!;
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/** Builds the listing for one images.csv row; throws with a clear message for anything it cannot map. */
export function toSample(r: Record<string, string>, folder: string): SampleRow {
  const id = r.image ?? '';
  const colour = COLOURS[r.colour ?? ''];
  const pattern = PATTERNS[r.pattern ?? ''];
  const fabric = FABRICS[r.fabric ?? ''];
  const sleeve = SLEEVES[r.sleeve_type ?? ''];
  if (!/^dress-\d{4}$/.test(id)) throw new Error(`unexpected image id ${JSON.stringify(id)}`);
  if (!colour || !pattern || !fabric || !sleeve || !r.dress_type || !r.neckline || !r.length) {
    throw new Error(`${id}: cannot map colour/pattern/fabric/sleeve (${r.colour} / ${r.pattern} / ${r.fabric} / ${r.sleeve_type})`);
  }
  const file = resolve(folder, 'images_original', `${id}.jpg`);
  if (!existsSync(file)) throw new Error(`${id}: image file missing (${file})`);
  const size = jpegSize(readFileSync(file));
  if (!size) throw new Error(`${id}: not a readable JPEG`);
  const num = id.slice(6);
  const type = r.dress_type === 'shirt dress' ? 'Shirt Dress' : `${title(r.dress_type)} Dress`;
  const patternWord = r.pattern === 'solid' ? '' : `${title(r.pattern!.replace('ethnic motifs', 'ethnic motif'))} `;
  const name = `${title(r.colour!)} ${patternWord}${type} (Sample ${num})`;
  const description =
    'Sample listing for the visual-search demo: this image was generated by AI (StyleFindAI, Stable Diffusion SDXL-Turbo). ' +
    'It is not a real garment and is not for sale.\n\n' +
    `It shows a ${r.length} ${r.dress_type}${r.dress_type === 'shirt dress' ? '' : ' dress'} in ${r.colour} with ` +
    `${r.pattern === 'solid' ? 'no print' : `a ${r.pattern} pattern`}, ${sleeve}, a ${r.neckline} and a ${r.fabric} look.`;
  return {
    image: id, file, name, slug: `stylefind-sample-${id}`, sku: `SF-${id.toUpperCase()}`, description,
    material: fabric[0], weaveType: fabric[1], texture: `${r.fabric} look (AI image, fibre not verified)`,
    pattern, colourName: title(r.colour!), colourHex: colour[0], colourFamily: colour[1], width: size.width, height: size.height,
  };
}

function args(argv: string[]) {
  const flag = (f: string) => argv.includes(f);
  const value = (f: string) => {
    const i = argv.indexOf(f);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const positional = argv.filter((a, i) => !a.startsWith('--') && !['--receipt', '--price'].includes(argv[i - 1] ?? ''));
  return { folder: positional[0], apply: flag('--apply'), remove: flag('--remove'), receipt: value('--receipt'), price: Number(value('--price') ?? 1999) };
}

async function remove(): Promise<void> {
  const { rows: s } = await pool.query<{ id: string; user_id: string }>('SELECT id, user_id FROM sellers WHERE slug = $1 AND is_sample', [SELLER_SLUG]);
  if (!s[0]) {
    console.log('Nothing to remove: the StyleFind sample seller does not exist.');
    return;
  }
  const { rows: ordered } = await pool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE p.seller_id = $1', [s[0].id]);
  if (ordered[0]!.n > 0) throw new Error(`Refusing: ${ordered[0]!.n} order lines reference sample products.`);
  const keys = await withTransaction(async (db) => {
    const { rows: imgs } = await db.query<{ storage_key: string }>(
      'SELECT pi.storage_key FROM product_images pi JOIN products p ON p.id = pi.product_id WHERE p.seller_id = $1', [s[0]!.id]);
    const { rowCount } = await db.query('DELETE FROM products WHERE seller_id = $1', [s[0]!.id]);
    await db.query('DELETE FROM sellers WHERE id = $1', [s[0]!.id]);
    await db.query('DELETE FROM users WHERE id = $1', [s[0]!.user_id]);
    console.log(`Deleted ${rowCount} sample products, the sample seller and its user.`);
    return imgs.map((r) => r.storage_key);
  });
  let removed = 0;
  for (const k of keys) {
    if (!k.startsWith(`${FOLDER}/`)) continue; // never touch any other upload
    const p = resolve(UPLOAD_ROOT, 'public', k);
    if (existsSync(p)) {
      rmSync(p);
      removed++;
    }
  }
  console.log(`Deleted ${removed} image files from uploads/public/${FOLDER}/.`);
}

async function main(): Promise<void> {
  const a = args(process.argv.slice(2));
  if (a.remove) return remove();
  if (!a.folder) throw new Error('Usage: samples:stylefind <generated-dresses folder> [--apply] [--receipt <file>] [--price <rupees>]');
  if (!(a.price > 0)) throw new Error('--price must be a positive number');

  const csv = parseCsv(readFileSync(resolve(a.folder, 'images.csv'), 'utf8'));
  const samples = csv.map((r) => toSample(r, a.folder!));
  const dupes = samples.length - new Set(samples.map((s) => s.slug)).size;
  if (dupes) throw new Error(`${dupes} duplicate image ids in images.csv`);

  const { rows: cat } = await pool.query<{ id: number }>("SELECT id FROM categories WHERE slug = 'dresses'");
  if (!cat[0]) throw new Error("Category 'dresses' not found");
  const { rows: clash } = await pool.query<{ n: number }>(
    `SELECT (SELECT count(*) FROM sellers WHERE slug = $1)::int + (SELECT count(*) FROM users WHERE email = $2)::int
          + (SELECT count(*) FROM product_variants WHERE sku = ANY($3))::int AS n`,
    [SELLER_SLUG, SELLER_EMAIL, samples.map((s) => s.sku)]);
  if (clash[0]!.n > 0) throw new Error('Refusing: the sample seller, its user or some SKUs already exist (run --remove first to start over).');

  const byFamily: Record<string, number> = {};
  for (const s of samples) byFamily[s.colourFamily] = (byFamily[s.colourFamily] ?? 0) + 1;
  console.log(`${samples.length} sample dresses validated (category 'dresses' id ${cat[0].id}); colour families: ${JSON.stringify(byFamily)}`);
  for (const s of samples.slice(0, 3)) console.log(`  e.g. ${s.sku}  ${s.name}  [${s.material}/${s.pattern}/${s.colourFamily}]  ${s.width}x${s.height}`);
  console.log(`Would add: 1 user, 1 seller, ${samples.length} products, ${samples.length} variants (price ₹${a.price}, stock 0), ` +
    `${samples.length} inventory rows, ${samples.length} images (copied to uploads/public/${FOLDER}/).`);
  if (!a.apply) {
    console.log('DRY RUN: nothing was written. Re-run with --apply to import.');
    return;
  }

  const dir = resolve(UPLOAD_ROOT, 'public', FOLDER);
  mkdirSync(dir, { recursive: true });
  const copied: string[] = [];
  const keys = new Map<string, string>();
  try {
    for (const s of samples) {
      const key = `${FOLDER}/${randomUUID()}.jpg`;
      copyFileSync(s.file, resolve(UPLOAD_ROOT, 'public', key));
      copied.push(key);
      keys.set(s.image, key);
    }
    const passwordHash = await hashPassword(randomBytes(32).toString('hex')); // never stored or shown: nobody can log in
    const receipt = await withTransaction(async (db) => {
      const { rows: u } = await db.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, role, full_name, email_verified_at) VALUES ($1, $2, 'SELLER', 'StyleFind Samples', now()) RETURNING id`,
        [SELLER_EMAIL, passwordHash]);
      const { rows: sel } = await db.query<{ id: string }>(
        `INSERT INTO sellers (user_id, business_name, slug, seller_type, description, display_location, status, approved_at, is_sample)
         VALUES ($1, 'StyleFind Sample Collection', $2, 'RETAILER', $3, 'Online (sample data)', 'APPROVED', now(), true) RETURNING id`,
        [u[0]!.id, SELLER_SLUG, 'AI-generated sample dresses from StyleFindAI, added so photo search can be demonstrated. Not real products and not for sale.']);
      const products: { sku: string; productId: string; imageKey: string }[] = [];
      for (const s of samples) {
        const { rows: p } = await db.query<{ id: string }>(
          `INSERT INTO products (seller_id, category_id, name, slug, description, material, pattern, weave_type, texture,
                                 usage_tags, occasion_tags, price_unit, is_retail_enabled, is_wholesale_enabled, status, published_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'{DRESS}','{}','PIECE',true,false,'ACTIVE',now()) RETURNING id`,
          [sel[0]!.id, cat[0]!.id, s.name, s.slug, s.description, s.material, s.pattern, s.weaveType, s.texture]);
        const { rows: v } = await db.query<{ id: string }>(
          `INSERT INTO product_variants (product_id, sku, colour_name, colour_hex, colour_family, base_price, moq, qty_step, is_default, size_label)
           VALUES ($1,$2,$3,$4,$5,$6,1,1,true,'One size') RETURNING id`,
          [p[0]!.id, s.sku, s.colourName, s.colourHex, s.colourFamily, a.price]);
        await db.query('INSERT INTO inventory (variant_id, quantity_on_hand, low_stock_threshold) VALUES ($1, 0, 0)', [v[0]!.id]);
        const key = keys.get(s.image)!;
        await db.query(
          `INSERT INTO product_images (product_id, variant_id, url, storage_key, alt_text, width_px, height_px, sort_order, is_primary)
           VALUES ($1,$2,$3,$4,$5,$6,$7,0,true)`,
          [p[0]!.id, v[0]!.id, `/media/uploads/${key}`, key, `${s.name} ${AI_NOTE}`, s.width, s.height]);
        products.push({ sku: s.sku, productId: p[0]!.id, imageKey: key });
      }
      return { sellerId: sel[0]!.id, userId: u[0]!.id, products };
    });
    console.log(`Imported ${receipt.products.length} sample products for seller ${receipt.sellerId}.`);
    if (a.receipt) {
      writeFileSync(a.receipt, `${JSON.stringify({ importedAt: new Date().toISOString(), ...receipt }, null, 2)}\n`);
      console.log(`Receipt written to ${a.receipt}`);
    }
  } catch (err) {
    for (const k of copied) rmSync(resolve(UPLOAD_ROOT, 'public', k), { force: true });
    console.error(`Import failed; nothing was committed and the ${copied.length} copied files were removed.`);
    throw err;
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isMain) {
  main()
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(() => closePool());
}
