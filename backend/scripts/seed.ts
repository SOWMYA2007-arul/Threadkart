/**
 * Loads the sample catalogue (database/seeds/catalogue.json) into the database.
 *
 *   npm run db:seed                         categories + sample sellers/products/collections
 *   npm run db:seed -- --no-synthetic-events  skip synthetic browsing events
 *
 * Safe to re-run: sample sellers (is_sample = true) and everything they own are replaced;
 * real sellers, customers and orders are never touched. Refuses to run in production unless
 * given --force (for a public demo), and then only with a non-default SEED_SELLER_PASSWORD.
 *
 * Synthetic events: a small set of clearly flagged (is_synthetic = true) product views
 * so the "Trending" rail is not empty in development. Production never counts them.
 */
import { refreshPopularity } from '../src/lib/popularity.js';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { env } from '../src/config/env.js';
import { closePool } from '../src/db/pool.js';
import { withTransaction } from '../src/db/tx.js';
import { hashPassword } from '../src/lib/password.js';

interface SeedVariant {
  sku: string; colourName: string; colourHex: string; colourFamily: string; designName: string | null; sizeLabel?: string | null;
  widthInches: number | null; packLabel: string | null; basePrice: number; mrp: number; moq: number; qtyStep: number;
  stock: number; lowStockThreshold: number; tiers: { minQuantity: number; unitPrice: number }[];
  /** One image per colour: set on the first size of each colour, null on the other sizes. */
  image: string | null;
}
interface SeedProduct {
  key: string; seller: string; category: string; name: string; slug: string; description: string; material: string;
  fibres: { fibre: string; percentage: number }[]; pattern: string; weaveType: string; texture: string; gsm: number;
  usageTags: string[]; occasionTags: string[]; priceUnit: string; retail: boolean; wholesale: boolean;
  care: string; shipping: string; publishedDaysAgo: number; variants: SeedVariant[];
  /** Product-level gallery images (e.g. a close-up of the fabric), shown after the colour images. */
  extraImages?: { file: string; alt: string }[];
}
interface SeedFile {
  categories: { slug: string; name: string; parent: string | null; description: string | null; sortOrder: number; taxRate: number }[];
  sellers: { key: string; businessName: string; sellerType: string; displayLocation: string; description: string; ownerName: string; email: string }[];
  products: SeedProduct[];
  collections: { slug: string; name: string; kind: string; description: string; startsOffsetDays: number | null; endsOffsetDays: number | null; products: string[] }[];
}

/**
 * Swatches: offered on ~2/3 of metre-sold retail fabrics (deterministic by SKU), priced at
 * 30% of one metre, between ₹40 and ₹150, rounded to ₹5.
 */
function swatchPriceFor(p: SeedProduct, v: SeedVariant): number | null {
  if (p.priceUnit !== 'METRE' || !p.retail) return null;
  const h = createHash('md5').update(v.sku).digest()[0]!;
  if (h % 3 === 0) return null;
  return Math.round(Math.min(150, Math.max(40, v.basePrice * 0.3)) / 5) * 5;
}

export const SAMPLE_COUPONS = [
  { code: 'WELCOME10', description: '10% off your order (up to ₹200) on orders above ₹500', type: 'PERCENT', value: 10, min: 500, max: 200 },
  { code: 'BULK500', description: '₹500 off wholesale orders above ₹10,000', type: 'FLAT', value: 500, min: 10000, max: null },
] as const;

// backend/scripts (tsx) or backend/dist/scripts (compiled, e.g. inside the Docker image).
export const SEED_FILE = [
  resolve(import.meta.dirname, '../../database/seeds/catalogue.json'),
  resolve(import.meta.dirname, '../../../database/seeds/catalogue.json'),
].find((f) => existsSync(f)) ?? resolve(import.meta.dirname, '../../database/seeds/catalogue.json');
/** Rendered sample images are square, 640 px. */
const SEED_IMAGE_PX = 640;
const SEED_IMAGE_DIRS = ['../../database/seeds', '../../../database/seeds'].map((d) => resolve(import.meta.dirname, d));
/**
 * `/media/seed/<file>?v=<content hash>`: a re-rendered image (or a real photo dropped into
 * database/seeds/photos) gets a new URL, so browsers never keep showing a cached old picture.
 */
/** Stock-photo credits written by `npm run photos:fetch` (database/seeds/photos/CREDITS.json). */
type PhotoCredit = { photographer: string; width: number; height: number; source?: string; license?: string };
function photoCredits(): Record<string, PhotoCredit> {
  for (const dir of SEED_IMAGE_DIRS) {
    const f = resolve(dir, 'photos', 'CREDITS.json');
    if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8')) as Record<string, PhotoCredit>;
  }
  return {};
}
/** A photo someone dropped into database/seeds/photos by hand (no credit entry): no note under it. */
function hasOwnPhoto(file: string): boolean {
  return SEED_IMAGE_DIRS.some((dir) => existsSync(resolve(dir, 'photos', file)));
}

function seedImageUrl(file: string): string {
  for (const dir of SEED_IMAGE_DIRS) {
    for (const sub of ['photos', 'images']) {
      const f = resolve(dir, sub, file);
      if (existsSync(f)) return `/media/seed/${file}?v=${createHash('sha256').update(readFileSync(f)).digest('hex').slice(0, 10)}`;
    }
  }
  return `/media/seed/${file}`;
}
export const SAMPLE_SELLER_PASSWORD = process.env.SEED_SELLER_PASSWORD ?? 'SampleSeller2026';

export async function seed(opts: { syntheticEvents: boolean; file?: string }) {
  const data = JSON.parse(readFileSync(opts.file ?? SEED_FILE, 'utf8')) as SeedFile;
  const passwordHash = await hashPassword(SAMPLE_SELLER_PASSWORD);
  const credits = photoCredits();
  const day = 86_400_000;

  const result = await withTransaction(async (db) => {
    // ---- categories (upsert by slug; parents are listed before children) ----
    const catId = new Map<string, number>();
    for (const c of data.categories) {
      const parentId = c.parent ? catId.get(c.parent) : null;
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO categories (slug, name, parent_id, description, sort_order, tax_rate)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, parent_id = EXCLUDED.parent_id,
           description = EXCLUDED.description, sort_order = EXCLUDED.sort_order
         RETURNING id`,
        [c.slug, c.name, parentId ?? null, c.description, c.sortOrder, c.taxRate],
      );
      catId.set(c.slug, rows[0]!.id);
    }

    // ---- remove previous sample data ----
    // Sample sellers are kept and updated in place (matched by key): customers may already have
    // ordered from them, and those orders must survive a re-seed. Their products are replaced
    // (order lines keep their own snapshot of name, price and variant).
    await db.query(`DELETE FROM collections WHERE slug = ANY($1)`, [data.collections.map((c) => c.slug)]);
    const { rows: oldSellers } = await db.query<{ id: string; user_id: string; slug: string }>('SELECT id, user_id, slug FROM sellers WHERE is_sample');
    if (oldSellers.length) await db.query('DELETE FROM products WHERE seller_id = ANY($1)', [oldSellers.map((s) => s.id)]);
    const keep = new Set(data.sellers.map((s) => s.key));
    for (const old of oldSellers.filter((o) => !keep.has(o.slug))) {
      // A sample seller dropped from the catalogue: remove it unless it has order history.
      const { rowCount } = await db.query('SELECT 1 FROM seller_orders WHERE seller_id = $1 LIMIT 1', [old.id]);
      if (!rowCount) {
        await db.query('DELETE FROM sellers WHERE id = $1', [old.id]);
        await db.query('DELETE FROM users WHERE id = $1', [old.user_id]);
      }
    }
    const existing = new Map(oldSellers.map((o) => [o.slug, o]));

    // ---- sample sellers (approved, fictional) ----
    const sellerId = new Map<string, string>();
    for (const s of data.sellers) {
      const prev = existing.get(s.key);
      if (prev) {
        await db.query(`UPDATE users SET email = $2, password_hash = $3, full_name = $4, email_verified_at = coalesce(email_verified_at, now()), status = 'ACTIVE'
                         WHERE id = $1`, [prev.user_id, s.email, passwordHash, s.ownerName]);
        await db.query(`UPDATE sellers SET business_name = $2, seller_type = $3, description = $4, display_location = $5, status = 'APPROVED'
                         WHERE id = $1`, [prev.id, s.businessName, s.sellerType, s.description, s.displayLocation]);
        sellerId.set(s.key, prev.id);
        continue;
      }
      const { rows: u } = await db.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, role, full_name, email_verified_at)
         VALUES ($1, $2, 'SELLER', $3, now()) RETURNING id`,
        [s.email, passwordHash, s.ownerName],
      );
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO sellers (user_id, business_name, slug, seller_type, description, display_location,
                              status, approved_at, is_sample)
         VALUES ($1, $2, $3, $4, $5, $6, 'APPROVED', now(), true) RETURNING id`,
        [u[0]!.id, s.businessName, s.key, s.sellerType, s.description, s.displayLocation],
      );
      sellerId.set(s.key, rows[0]!.id);
    }

    // ---- products ----
    const productId = new Map<string, string>();
    for (const p of data.products) {
      const published = new Date(Date.now() - p.publishedDaysAgo * day - Math.floor(Math.random() * day));
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO products (seller_id, category_id, name, slug, description, material, pattern, weave_type, texture,
                               gsm, usage_tags, occasion_tags, price_unit, is_retail_enabled, is_wholesale_enabled,
                               care_instructions, shipping_info, status, published_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'ACTIVE',$18,$18) RETURNING id`,
        [sellerId.get(p.seller), catId.get(p.category), p.name, p.slug, p.description, p.material, p.pattern, p.weaveType,
         p.texture, p.gsm, p.usageTags, p.occasionTags, p.priceUnit, p.retail, p.wholesale, p.care, p.shipping, published],
      );
      const pid = rows[0]!.id;
      productId.set(p.key, pid);
      for (const f of p.fibres) {
        await db.query('INSERT INTO product_fibres (product_id, fibre, percentage) VALUES ($1, $2, $3)', [pid, f.fibre, f.percentage]);
      }
      let imageOrder = 0;
      for (const [i, v] of p.variants.entries()) {
        const { rows: vr } = await db.query<{ id: string }>(
          `INSERT INTO product_variants (product_id, sku, colour_name, colour_hex, colour_family, design_name, width_inches,
                                         pack_label, base_price, mrp, moq, qty_step, is_default, swatch_price, size_label)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
          [pid, v.sku, v.colourName, v.colourHex, v.colourFamily, v.designName, v.widthInches, v.packLabel, v.basePrice,
           v.mrp >= v.basePrice ? v.mrp : v.basePrice, v.moq, v.qtyStep, i === 0, swatchPriceFor(p, v), v.sizeLabel ?? null],
        );
        const vid = vr[0]!.id;
        await db.query('INSERT INTO inventory (variant_id, quantity_on_hand, low_stock_threshold) VALUES ($1, $2, $3)', [vid, v.stock, v.lowStockThreshold]);
        if (v.stock > 0) {
          await db.query(
            `INSERT INTO stock_movements (variant_id, movement_type, quantity, reference_type, note) VALUES ($1, 'RESTOCK', $2, 'MANUAL', 'sample seed')`,
            [vid, v.stock],
          );
        }
        for (const t of v.tiers) {
          await db.query('INSERT INTO price_tiers (variant_id, min_quantity, unit_price) VALUES ($1, $2, $3)', [vid, t.minQuantity, t.unitPrice]);
        }
        if (v.image) {
          const credit = credits[v.image];
          const alt = credit ? `${p.name} in ${v.colourName} (photo by ${credit.photographer} on ${credit.source ?? 'Pexels'}${credit.license ? `, ${credit.license}` : ''})`
            : hasOwnPhoto(v.image) ? `${p.name} in ${v.colourName}` : `${p.name} in ${v.colourName} (illustration)`;
          await db.query(
            `INSERT INTO product_images (product_id, variant_id, url, storage_key, alt_text, width_px, height_px, sort_order, is_primary)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [pid, vid, seedImageUrl(v.image), `seed/${v.image}`, alt, credit?.width ?? SEED_IMAGE_PX, credit?.height ?? SEED_IMAGE_PX, imageOrder, imageOrder === 0],
          );
          imageOrder++;
        }
      }
      // a drawn close-up next to real photos would look odd: photographed products show photos only
      const photographed = p.variants.some((v) => v.image && credits[v.image]);
      for (const x of photographed ? [] : p.extraImages ?? []) {
        await db.query(
          `INSERT INTO product_images (product_id, variant_id, url, storage_key, alt_text, width_px, height_px, sort_order, is_primary)
           VALUES ($1, NULL, $2, $3, $4, $5, $5, $6, false)`,
          [pid, seedImageUrl(x.file), `seed/${x.file}`, `${x.alt} (illustration)`, SEED_IMAGE_PX, imageOrder++],
        );
      }
    }

    // ---- collections (date windows relative to today so the demo never goes stale) ----
    for (const [i, c] of data.collections.entries()) {
      const starts = c.startsOffsetDays === null ? null : new Date(Date.now() + c.startsOffsetDays * day);
      const ends = c.endsOffsetDays === null ? null : new Date(Date.now() + c.endsOffsetDays * day);
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO collections (name, slug, kind, description, starts_at, ends_at, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [c.name, c.slug, c.kind, c.description, starts, ends, i],
      );
      for (const [j, key] of c.products.entries()) {
        const pid = productId.get(key);
        if (pid) await db.query('INSERT INTO collection_products (collection_id, product_id, sort_order) VALUES ($1, $2, $3)', [rows[0]!.id, pid, j]);
      }
    }

    // ---- sample coupons ----
    for (const c of SAMPLE_COUPONS) {
      await db.query(
        `INSERT INTO coupons (code, description, discount_type, discount_value, min_order_amount, max_discount)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, discount_type = EXCLUDED.discount_type,
           discount_value = EXCLUDED.discount_value, min_order_amount = EXCLUDED.min_order_amount,
           max_discount = EXCLUDED.max_discount, is_active = true`,
        [c.code, c.description, c.type, c.value, c.min, c.max],
      );
    }

    // ---- synthetic browsing events (flagged) ----
    let events = 0;
    if (opts.syntheticEvents) {
      const ids = [...productId.values()];
      const actor = (n: number) => createHash('sha256').update(`synthetic-actor-${n}`).digest('hex');
      for (let k = 0; k < 30; k++) {
        const pid = ids[(k * 37) % ids.length]!;
        const weight = 30 - k; // a few products clearly more popular than others
        for (let e = 0; e < weight; e++) {
          const type = e % 11 === 0 ? 'CART_ADD' : e % 5 === 0 ? 'WISHLIST_ADD' : 'VIEW';
          await db.query(
            `INSERT INTO product_events (actor_hash, product_id, event_type, source, is_synthetic, created_at)
             VALUES ($1, $2, $3, 'DIRECT', true, now() - ($4 || ' hours')::interval)`,
            [actor(e % 15), pid, type, String((e * 7 + k) % 160)],
          );
          events++;
        }
      }
    }

    return { categories: catId.size, sellers: sellerId.size, products: productId.size, collections: data.collections.length, syntheticEvents: events };
  });
  await refreshPopularity(); // popular sort + trending read the precomputed view
  return result;
}

// CLI entry (skipped when imported by tests)
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  if (env.isProd && !process.argv.includes('--force')) {
    console.error('Refusing to seed sample data in production (add --force for a demo deployment).');
    process.exit(1);
  }
  // The default sample-seller password is published in this repository: on a public demo,
  // anyone could sign in as a sample seller with it.
  if (env.isProd && (!process.env.SEED_SELLER_PASSWORD || process.env.SEED_SELLER_PASSWORD.length < 12)) {
    console.error('Set SEED_SELLER_PASSWORD (12+ characters, not the default) before seeding a production demo.');
    process.exit(1);
  }
  seed({ syntheticEvents: !process.argv.includes('--no-synthetic-events') })
    .then((r) => {
      console.log(`Seeded ${r.categories} categories, ${r.sellers} sample sellers, ${r.products} products, ${r.collections} collections, ${r.syntheticEvents} synthetic events.`);
      console.log(`Sample seller logins: <key>@sample.threadkart.local / ${SAMPLE_SELLER_PASSWORD} (e.g. ganga@sample.threadkart.local)`);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(() => closePool());
}
