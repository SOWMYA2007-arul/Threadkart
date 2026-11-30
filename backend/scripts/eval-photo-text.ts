/**
 * Option 2B evaluation: how much do words added to a photo change what photo search finds, and at which
 * IMAGE_TEXT_WEIGHT?
 *
 * Query photos: StyleFind sample dresses (their files under backend/uploads/public). For each photo and
 * each edit ("in blue", "with stripes", ...) the AI service's photo search is called with the photo alone
 * and with the words at several weights (POST /v1/image-search, text_weight per request). The query's own
 * product is ignored when scoring. For the top 10 it measures:
 *   wanted@10 : share with the asked-for colour family (any active variant) or pattern
 *   dress@10  : share that are still dresses (did the words keep the garment type?)
 * This measures the VECTOR effect only: the colour requirement applied by the website afterwards would
 * make wanted@10 100% for colour edits whenever any such product is in the candidates.
 *
 * Option 2C (re-ranking, applied by the website after the AI service) is measured with the same code the
 * website uses (modules/catalogue/rerank.ts), at the default weight 1:
 *   pattern edits: asked-for pattern share in the top 10, without vs with re-ranking
 *   photo alone  : share of the top 10 sharing a colour family with the query dress, without vs with re-ranking
 *
 * Read-only: the database is only read (one READ ONLY transaction, rolled back) and the AI service is the
 * read-only test container; nothing is logged or stored.
 *
 *   npx tsx backend/scripts/eval-photo-text.ts <out-folder> [photos=15]
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { closePool, pool } from '../src/db/pool.js';
import { aiRequest } from '../src/lib/aiClient.js';
import { UPLOAD_ROOT } from '../src/lib/storage.js';
import { PHOTO_WEIGHTS, rerank, rerankFacts, RERANK_TOP, scoreBase, type Facts as RerankFacts } from '../src/modules/catalogue/rerank.js';

export const EDITS = [
  { text: 'in blue', colour: 'BLUE' },
  { text: 'in red', colour: 'RED' },
  { text: 'in black', colour: 'BLACK' },
  { text: 'in yellow', colour: 'YELLOW' },
  { text: 'with stripes', pattern: 'STRIPES' },
  { text: 'floral print', pattern: 'FLORAL' },
  { text: 'checked', pattern: 'CHECKS' },
] as const;
export const WEIGHTS = [0, 0.5, 1, 1.5, 2] as const;
const TOP = 10;

interface Facts {
  colours: string[];
  pattern: string;
  dress: boolean;
}

export function shares(ids: string[], facts: Map<string, Facts>, edit: { colour?: string; pattern?: string }, self: string, k = TOP): { wanted: number; dress: number } {
  const top = ids.filter((id) => id !== self).slice(0, k);
  if (!top.length) return { wanted: 0, dress: 0 };
  const f = top.map((id) => facts.get(id));
  const wanted = f.filter((x) => x && (edit.colour ? x.colours.includes(edit.colour) : x.pattern === edit.pattern)).length;
  return { wanted: wanted / k, dress: f.filter((x) => x?.dress).length / k };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (x: number) => `${Math.round(x * 100)}%`;

async function main() {
  const [outDir, n = '15'] = process.argv.slice(2);
  if (!outDir) {
    console.error('usage: npx tsx backend/scripts/eval-photo-text.ts <out-folder> [photos=15]');
    process.exit(2);
  }
  const client = await pool.connect();
  let facts = new Map<string, Facts>();
  let rfacts = new Map<string, RerankFacts>();
  let photos: { productId: string; key: string; colours: string[]; pattern: string }[];
  try {
    await client.query('BEGIN READ ONLY');
    const f = await client.query<{ id: string; colours: string[]; pattern: string; dress: boolean }>(
      `SELECT p.id, coalesce(array_agg(DISTINCT v.colour_family) FILTER (WHERE v.colour_family IS NOT NULL), '{}') AS colours, p.pattern,
              (c.slug = 'dresses' OR pc.slug = 'dresses') AS dress
         FROM products p JOIN categories c ON c.id = p.category_id LEFT JOIN categories pc ON pc.id = c.parent_id
         LEFT JOIN product_variants v ON v.product_id = p.id AND v.is_active
        WHERE p.status = 'ACTIVE' GROUP BY p.id, c.slug, pc.slug`,
    );
    facts = new Map(f.rows.map((r) => [r.id, { colours: r.colours, pattern: r.pattern, dress: r.dress }]));
    rfacts = await rerankFacts(client, f.rows.map((r) => r.id));
    // Every k-th sample dress, so the photos spread over colours and styles; same choice on every run.
    const s = await client.query<{ product_id: string; storage_key: string }>(
      `SELECT pi.product_id, pi.storage_key FROM product_images pi JOIN products p ON p.id = pi.product_id JOIN sellers s ON s.id = p.seller_id
        WHERE s.slug = 'stylefind-sample-collection' AND p.status = 'ACTIVE' ORDER BY p.slug, pi.sort_order`,
    );
    const step = Math.max(1, Math.floor(s.rows.length / Number(n)));
    photos = s.rows.filter((_, i) => i % step === 0).slice(0, Number(n)).map((r) => ({ productId: r.product_id, key: r.storage_key, ...facts.get(r.product_id)! }));
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
  if (!photos.length) {
    console.error('No StyleFind sample dresses found; nothing was evaluated.');
    await closePool();
    process.exit(1);
  }

  type Row = { edit: string; weight: number; wanted: number; dress: number };
  const rows: Row[] = [];
  type AiResult = { results: { productId: string; score: number }[]; queryColours: { family: string; share: number }[]; text?: { colours: string[]; patterns: string[]; garments?: string[]; fabric?: boolean } | null };
  /** The website's re-ranking (2C) applied to an AI result list. */
  const reranked = (r: AiResult) => {
    const top = r.results.slice(0, RERANK_TOP);
    const want = { colours: r.text?.colours ?? [], patterns: r.text?.patterns ?? [], garments: r.text?.garments ?? [], fabric: r.text?.fabric ?? false };
    return rerank(top.map((x) => x.productId), rfacts, want, PHOTO_WEIGHTS, scoreBase(top.map((x) => x.score)), r.queryColours).ids;
  };
  const sameColour = (ids: string[], self: string) => {
    const mine = new Set(facts.get(self)?.colours ?? []);
    const top = ids.filter((id) => id !== self).slice(0, TOP);
    return top.filter((id) => (facts.get(id)?.colours ?? []).some((c) => mine.has(c))).length / TOP;
  };
  const rr: { kind: 'pattern' | 'photo'; photo: string; edit: string | null; before: number; after: number }[] = [];
  const photoOnly = new Set<string>();
  let done = 0;
  for (const photo of photos) {
    const bytes = readFileSync(resolve(UPLOAD_ROOT, 'public', photo.key));
    for (const edit of EDITS) {
      // An edit the photo already satisfies says nothing ("in blue" on a blue dress): skip it.
      if (('colour' in edit && photo.colours.includes(edit.colour)) || ('pattern' in edit && photo.pattern === edit.pattern)) continue;
      for (const weight of WEIGHTS) {
        const form = new FormData();
        form.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), 'query');
        if (weight > 0) {
          form.append('text', edit.text);
          form.append('text_weight', String(weight));
        }
        const r = await aiRequest<AiResult>('/v1/image-search', { method: 'POST', body: form, timeoutMs: 60_000 });
        const ids = r.results.map((x) => x.productId);
        rows.push({ edit: edit.text, weight, ...shares(ids, facts, edit, photo.productId) });
        if (weight === 1 && 'pattern' in edit) rr.push({ kind: 'pattern', photo: photo.productId, edit: edit.text, before: shares(ids, facts, edit, photo.productId).wanted, after: shares(reranked(r), facts, edit, photo.productId).wanted });
        if (weight === 0 && !photoOnly.has(photo.productId)) {
          photoOnly.add(photo.productId);
          rr.push({ kind: 'photo', photo: photo.productId, edit: null, before: sameColour(ids, photo.productId), after: sameColour(reranked(r), photo.productId) });
        }
      }
    }
    done++;
    process.stdout.write(`\rphotos done: ${done}/${photos.length}`);
  }
  await closePool();

  const byWeight = WEIGHTS.map((w) => {
    const sel = rows.filter((r) => r.weight === w);
    return { weight: w, wanted: mean(sel.map((r) => r.wanted)), dress: mean(sel.map((r) => r.dress)), n: sel.length };
  });
  const base = byWeight[0]!;
  // Recommended: the most "wanted" while keeping at least 80% of the photo-only dress share (the photo still matters).
  const ok = byWeight.filter((x) => x.weight > 0 && x.dress >= 0.8 * base.dress);
  const best = ok.sort((a, b) => b.wanted - a.wanted || a.weight - b.weight)[0];
  const md = [
    '# Option 2B: photo + text search',
    '',
    `Query photos: ${photos.length} StyleFind sample dresses; ${rows.length / WEIGHTS.length} photo+edit pairs (edits the photo already satisfied are skipped). Weight 0 = photo alone.`,
    '',
    '| weight | asked-for colour/pattern in top 10 | still a dress in top 10 |',
    '|---|---|---|',
    ...byWeight.map((x) => `| ${x.weight} | ${pct(x.wanted)} | ${pct(x.dress)} |`),
    '',
    '## Per edit (asked-for share in top 10)',
    '',
    `| edit | ${WEIGHTS.map((w) => `w=${w}`).join(' | ')} |`,
    `|---|${WEIGHTS.map(() => '---').join('|')}|`,
    ...EDITS.map((e) => `| ${e.text} | ${WEIGHTS.map((w) => pct(mean(rows.filter((r) => r.edit === e.text && r.weight === w).map((r) => r.wanted)))).join(' | ')} |`),
    '',
    best ? `Recommended IMAGE_TEXT_WEIGHT: **${best.weight}** (most asked-for results while keeping ≥80% of the photo-only dress share).` : 'No weight kept 80% of the photo-only dress share; keep a low weight.',
    '',
    '## Re-ranking (2C), weight 1',
    '',
    '| measure | without re-ranking | with re-ranking |',
    '|---|---|---|',
    ...(['pattern', 'photo'] as const).map((k) => {
      const sel = rr.filter((x) => x.kind === k);
      const label = k === 'pattern' ? `asked-for pattern in top 10 (${sel.length} pattern edits)` : `same colour family as the photo's dress in top 10 (${sel.length} photos, no words)`;
      return `| ${label} | ${pct(mean(sel.map((x) => x.before)))} | ${pct(mean(sel.map((x) => x.after)))} |`;
    }),
    '',
  ].join('\n');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'photo-text-eval.md'), md);
  // Every measurement, so any summary number can be checked: the weight sweep (rows) and each re-ranking pair (rerank).
  writeFileSync(join(outDir, 'photo-text-eval.json'), JSON.stringify({ rows, rerank: rr }, null, 1));
  console.log(`\n\n${md}\nwrote ${join(outDir, 'photo-text-eval.md')}`);
}

if (process.argv[1]?.endsWith('eval-photo-text.ts')) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
