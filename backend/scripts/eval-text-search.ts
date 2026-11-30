/**
 * Text-search side of the real-photo evaluation (ai-service/image_search/evaluate_real.py).
 *
 * For every row of queries.csv, runs the website's own catalogue search (searchProgressive, the same
 * function GET /api/products uses) with the row's text_description, and writes the ranked product slugs
 * and p50/p95 latency to a JSON file that evaluate_real.py reads with --text-results.
 *
 * Read-only: everything runs inside one READ ONLY transaction that is rolled back at the end, so the
 * database refuses any write. Nothing is stored.
 *
 *   npx tsx backend/scripts/eval-text-search.ts <queries.csv> <out.json>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { productQuerySchema } from '@threadkart/shared';
import { closePool, pool } from '../src/db/pool.js';
import { searchProgressive } from '../src/modules/catalogue/catalogue.repo.js';
import { parseCsv } from './lib/csv.js';

const percentile = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const idx = (s.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const a = s[lo] ?? 0;
  const b = s[hi] ?? a;
  return a + (b - a) * (idx - lo);
};

async function main() {
  const [csvPath, outPath] = process.argv.slice(2);
  if (!csvPath || !outPath) {
    console.error('usage: npx tsx backend/scripts/eval-text-search.ts <queries.csv> <out.json>');
    process.exit(2);
  }
  const rows = parseCsv(readFileSync(csvPath, 'utf8'));
  const client = await pool.connect();
  const ranked: Record<string, string[]> = {};
  const times: number[] = [];
  const skipped: string[] = [];
  try {
    await client.query('BEGIN READ ONLY');
    for (const r of rows) {
      const id = r.query_id;
      const text = r.text_description;
      if (!id || !text) {
        if (id) skipped.push(id);
        continue;
      }
      const q = productQuerySchema.parse({ q: text, page: 1, pageSize: 48 });
      const t0 = performance.now();
      const { items } = await searchProgressive(client, q, null);
      times.push(performance.now() - t0);
      ranked[id] = items.map((p) => p.slug);
    }
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await closePool();
  }
  writeFileSync(outPath, JSON.stringify({ ranked, latency: [percentile(times, 0.5), percentile(times, 0.95)], skipped }, null, 1));
  console.log(`text search: ${Object.keys(ranked).length} queries, ${skipped.length} without a description; wrote ${outPath}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
