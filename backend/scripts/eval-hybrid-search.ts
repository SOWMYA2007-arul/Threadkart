/**
 * Option 2A/2C evaluation: keyword search alone vs keyword + visual (CLIP text-to-image) search, without
 * and with re-ranking.
 *
 * For each query in docs/evaluation/hybrid-text/queries.json, runs the website's own search functions three
 * times: searchProgressive (keyword search), hybridSearch with re-ranking off (2A) and on (2C), and scores the
 * top 10 against the query's relevance conditions (category / pattern / colour / name words).
 *
 * Read-only: all SQL runs in one READ ONLY transaction that is rolled back, so the database refuses any
 * write; search_events are not logged (logging happens in the HTTP route, which is not used here).
 * Needs the AI service running with the 2A code (POST /v1/text-search), e.g. the read-only test container.
 *
 *   npx tsx backend/scripts/eval-hybrid-search.ts docs/evaluation/hybrid-text/queries.json <out-folder>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { productQuerySchema } from '@threadkart/shared';
import { closePool, pool, type Queryable } from '../src/db/pool.js';
import { searchProgressive } from '../src/modules/catalogue/catalogue.repo.js';
import { hybridSearch, visualTextHits } from '../src/modules/catalogue/hybrid-search.js';

export interface Relevance {
  category?: string[];
  pattern?: string[];
  colour?: string[];
  nameAny?: string[];
}
export interface EvalQuery {
  id: string;
  kind: string;
  q: string;
  relevant: Relevance;
}
export interface ProductFacts {
  id: string;
  name: string;
  category: string;
  parentCategory: string | null;
  pattern: string;
  colours: string[];
}

const TOP = 10;

export function isRelevant(p: ProductFacts, r: Relevance): boolean {
  if (r.category && !r.category.includes(p.category) && !(p.parentCategory && r.category.includes(p.parentCategory))) return false;
  if (r.pattern && !r.pattern.includes(p.pattern)) return false;
  if (r.colour && !p.colours.some((c) => r.colour!.includes(c))) return false;
  if (r.nameAny && !r.nameAny.some((w) => p.name.toLowerCase().includes(w.toLowerCase()))) return false;
  return true;
}

/** precision@k over the first k results (k fixed, so fewer than k results lowers it), and whether result 1 is relevant. */
export function score(ids: string[], facts: Map<string, ProductFacts>, r: Relevance, k = TOP): { precision: number; hit1: boolean; relevantInTop: number } {
  const top = ids.slice(0, k);
  const rel = top.filter((id) => facts.has(id) && isRelevant(facts.get(id)!, r)).length;
  return { precision: rel / k, hit1: Boolean(top[0] && facts.has(top[0]) && isRelevant(facts.get(top[0])!, r)), relevantInTop: rel };
}

async function loadFacts(db: Queryable): Promise<Map<string, ProductFacts>> {
  const { rows } = await db.query<ProductFacts>(
    `SELECT p.id, p.name, c.slug AS category, pc.slug AS "parentCategory", p.pattern,
            coalesce(array_agg(DISTINCT v.colour_family) FILTER (WHERE v.colour_family IS NOT NULL), '{}') AS colours
       FROM products p
       JOIN categories c ON c.id = p.category_id
       LEFT JOIN categories pc ON pc.id = c.parent_id
       LEFT JOIN product_variants v ON v.product_id = p.id AND v.is_active
      WHERE p.status = 'ACTIVE'
      GROUP BY p.id, c.slug, pc.slug`,
  );
  return new Map(rows.map((r) => [r.id, r]));
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;

async function main() {
  const [queriesPath, outDir] = process.argv.slice(2);
  if (!queriesPath || !outDir) {
    console.error('usage: npx tsx backend/scripts/eval-hybrid-search.ts <queries.json> <out-folder>');
    process.exit(2);
  }
  const queries = (JSON.parse(readFileSync(queriesPath, 'utf8')) as { queries: EvalQuery[] }).queries;
  if (!(await visualTextHits('a photo of a dress'))?.hits.length) {
    console.error('The AI service did not answer POST /v1/text-search (is the 2A AI image running on AI_SERVICE_URL, with TEXT_VISUAL_SEARCH not false?). Nothing was evaluated.');
    await closePool();
    process.exit(1);
  }
  const client = await pool.connect();
  const rows: Record<string, unknown>[] = [];
  try {
    await client.query('BEGIN READ ONLY');
    const facts = await loadFacts(client);
    for (const query of queries) {
      const q = productQuerySchema.parse({ q: query.q, page: 1, pageSize: 48 });
      const inCatalogue = [...facts.values()].filter((p) => isRelevant(p, query.relevant)).length;
      let t0 = performance.now();
      const kw = await searchProgressive(client, q, null);
      const kwMs = performance.now() - t0;
      t0 = performance.now();
      const hy = await hybridSearch(client, q, null, { rerank: false, colourFilter: false }); // 2A as it was
      const hyMs = performance.now() - t0;
      t0 = performance.now();
      const rr = await hybridSearch(client, q, null, { rerank: true, colourFilter: true }); // 2C re-ranking + 2D colour filter
      const rrMs = performance.now() - t0;
      const kwIds = kw.items.map((i) => i.id);
      const hyIds = hy.items.map((i) => i.id);
      const rrIds = rr.items.map((i) => i.id);
      const a = score(kwIds, facts, query.relevant);
      const b = score(hyIds, facts, query.relevant);
      const c = score(rrIds, facts, query.relevant);
      rows.push({
        id: query.id, kind: query.kind, q: query.q, relevantInCatalogue: inCatalogue,
        keyword: { mode: kw.mode, results: kw.total, ...a, ms: Math.round(kwMs), top: kwIds.slice(0, TOP).map((id) => facts.get(id)?.name ?? id) },
        hybrid: { mode: hy.mode, results: hy.total, visualMatches: hy.visualMatches, ...b, ms: Math.round(hyMs), top: hyIds.slice(0, TOP).map((id) => facts.get(id)?.name ?? id) },
        reranked: { mode: rr.mode, results: rr.total, visualMatches: rr.visualMatches, ...c, ms: Math.round(rrMs), top: rrIds.slice(0, TOP).map((id) => facts.get(id)?.name ?? id) },
      });
      console.log(`${query.id} ${query.q.padEnd(32)} keyword ${pct(a.precision).padStart(4)}  hybrid ${pct(b.precision).padStart(4)}  re-ranked ${pct(c.precision).padStart(4)}`);
    }
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await closePool();
  }

  type Side = { precision: number; hit1: boolean; results: number; ms: number };
  type Kind = 'keyword' | 'hybrid' | 'reranked';
  const scored = rows.filter((r) => (r.relevantInCatalogue as number) > 0);
  const summary = (kind: string | null) => {
    const sel = scored.filter((r) => !kind || r.kind === kind);
    const side = (k: Kind) => sel.map((r) => r[k] as Side);
    const line = (k: Kind) => {
      const s = side(k);
      return `| ${kind ?? 'all'} | ${k} | ${sel.length} | ${pct(mean(s.map((x) => x.precision)))} | ${pct(mean(s.map((x) => (x.hit1 ? 1 : 0))))} | ${s.filter((x) => x.results === 0).length} | ${Math.round(mean(s.map((x) => x.ms)))} ms |`;
    };
    return [line('keyword'), line('hybrid'), line('reranked')];
  };
  const md = [
    '# Option 2A/2C/2D: keyword vs keyword + visual text search (2A), then with re-ranking and the colour filter (2C+2D, "reranked")',
    '',
    `Queries: ${rows.length} (${rows.length - scored.length} skipped: nothing relevant in the catalogue). Relevance = catalogue attributes (see queries.json).`,
    '',
    '| queries | search | n | precision@10 | first result relevant | zero results | mean time |',
    '|---|---|---|---|---|---|---|',
    ...summary(null), ...summary('descriptive'), ...summary('named textile'),
    '',
    '## Per query',
    '',
    '| id | query | relevant in catalogue | keyword P@10 | hybrid P@10 | re-ranked P@10 | visual-only results |',
    '|---|---|---|---|---|---|---|',
    ...rows.map((r) => {
      const k = r.keyword as Side & { relevantInTop: number };
      const h = r.hybrid as Side & { relevantInTop: number; visualMatches: number };
      const x = r.reranked as Side;
      return `| ${r.id} | ${r.q} | ${r.relevantInCatalogue} | ${pct(k.precision)} | ${pct(h.precision)} | ${pct(x.precision)} | ${h.visualMatches} |`;
    }),
    '',
  ].join('\n');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'hybrid-eval.md'), md);
  writeFileSync(join(outDir, 'hybrid-eval.json'), JSON.stringify(rows, null, 1));
  console.log(`\n${md.split('## Per query')[0]}wrote ${join(outDir, 'hybrid-eval.md')} and hybrid-eval.json`);
}

if (process.argv[1]?.endsWith('eval-hybrid-search.ts')) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
