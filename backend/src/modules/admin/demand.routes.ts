/**
 * Demand Intelligence for admins: what shoppers search for, what they can't find, and what they buy.
 *
 * Privacy rules enforced here (not in the UI):
 *  - Only aggregates. No endpoint returns an event, an actor hash or a per-person sequence.
 *  - k-anonymity: every published number is computed over at least DEMAND_MIN_USERS distinct people;
 *    smaller groups, weeks, facets, wordings and previous-period counts are withheld (null) or left out.
 *  - Windows are whole weeks (Mon-Sun in DEMAND_TIMEZONE) and end at the last complete week, so numbers
 *    change once a week; this limits learning about one person by comparing overlapping windows.
 *  - Wordings are shown only if at least k different people typed exactly that text; long digit runs
 *    are masked anyway.
 * Groups, weekly aggregates and suggestions are computed by the AI service's demand job.
 */
import { Router } from 'express';
import {
  demandQuerySchema,
  type AttributeRow,
  type DemandAttributesResponse,
  type DemandGroupDetail,
  type DemandGroupRow,
  type DemandGroupsResponse,
  type DemandOpportunitiesResponse,
  type DemandOpportunity,
  type DemandOverview,
  type DemandQuery,
  type DemandRun,
  type DemandWindow,
  type FunnelRates,
  type SearchKind,
  type SupplySnapshot,
} from '@threadkart/shared';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { aiRequest } from '../../lib/aiClient.js';
import { writeAudit } from '../../lib/audit.js';
import { errors } from '../../lib/errors.js';
import { trendStatus } from '../../lib/stats.js';
import { authenticate, requireRole } from '../../middleware/auth.js';

interface Win {
  start: Date;
  end: Date;
  prev: Date;
  endDay: string;
  info: DemandWindow;
}

const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : 0);
const maskDigits = (s: string) => s.replace(/\d{6,}/g, '######');

async function windowFor(weeks: number): Promise<Win> {
  const { rows } = await pool.query<{ end_ts: Date; start_ts: Date; prev_ts: Date; from_day: string; to_day: string; prev_day: string; end_day: string }>(
    `WITH e AS (SELECT date_trunc('week', now() AT TIME ZONE $1) AS l)
     SELECT (l AT TIME ZONE $1) AS end_ts,
            ((l - make_interval(weeks => $2)) AT TIME ZONE $1) AS start_ts,
            ((l - make_interval(weeks => 2 * $2)) AT TIME ZONE $1) AS prev_ts,
            to_char(l - make_interval(weeks => $2), 'YYYY-MM-DD') AS from_day,
            to_char(l - interval '1 day', 'YYYY-MM-DD') AS to_day,
            to_char(l - make_interval(weeks => 2 * $2), 'YYYY-MM-DD') AS prev_day,
            to_char(l, 'YYYY-MM-DD') AS end_day
       FROM e`,
    [env.DEMAND_TIMEZONE, weeks],
  );
  const r = rows[0]!;
  return { start: r.start_ts, end: r.end_ts, prev: r.prev_ts, endDay: r.end_day, info: { from: r.from_day, to: r.to_day, weeks, previousFrom: r.prev_day, timezone: env.DEMAND_TIMEZONE } };
}

/** Per search: did it lead to a product view / cart add / purchase attributed to it? */
const CONV = `conv AS (
  SELECT pe.search_event_id AS id, bool_or(pe.event_type = 'VIEW') AS clicked,
         bool_or(pe.event_type = 'CART_ADD') AS carted, bool_or(pe.event_type = 'PURCHASE') AS purchased
    FROM product_events pe
   WHERE pe.search_event_id IS NOT NULL AND pe.created_at >= $1 AND ($4 OR NOT pe.is_synthetic)
   GROUP BY 1)`;

/** Search events in [prev, end) with `cur` marking the current window. Params: $1 prev, $2 start, $3 end, $4 includeSimulated. */
const EV = (extraWhere = '') => `ev AS (
  SELECT se.id, se.search_type, se.cluster_id, se.query_id, se.actor_hash, se.result_count, se.is_synthetic,
         search_is_unmet(se.search_type, se.result_count, se.filters) AS unmet, se.created_at >= $2 AS cur
    FROM search_events se
   WHERE se.created_at >= $1 AND se.created_at < $3 AND ($4 OR NOT se.is_synthetic) ${extraWhere})`;

interface FunnelRow {
  searches: number;
  searchers: number;
  zero: number;
  unmet: number;
  clicked: number;
  carted: number;
  purchased: number;
}

function rates(r: FunnelRow, k: number): FunnelRates | null {
  if (r.searchers < k) return null;
  return {
    searches: r.searches,
    searchers: r.searchers,
    zeroResultPct: pct(r.zero, r.searches),
    unmetPct: pct(r.unmet, r.searches),
    clickPct: pct(r.clicked, r.searches),
    cartPct: pct(r.carted, r.searches),
    purchasePct: pct(r.purchased, r.searches),
  };
}

function toRun(r: Record<string, unknown> | undefined): DemandRun | null {
  if (!r) return null;
  return {
    id: Number(r.id),
    status: r.status as DemandRun['status'],
    startedAt: (r.started_at as Date).toISOString(),
    finishedAt: r.finished_at ? (r.finished_at as Date).toISOString() : null,
    method: r.method as DemandRun['method'],
    stats: r.stats as Record<string, unknown>,
    error: (r.error as string | null) ?? null,
  };
}

async function lastRun(okOnly = false): Promise<DemandRun | null> {
  const { rows } = await pool.query(`SELECT * FROM demand_runs ${okOnly ? `WHERE status = 'OK'` : ''} ORDER BY id DESC LIMIT 1`);
  return toRun(rows[0]);
}

async function overview(q: DemandQuery): Promise<DemandOverview> {
  const k = env.DEMAND_MIN_USERS;
  const w = await windowFor(q.weeks);
  const { rows } = await pool.query<FunnelRow & { cur: boolean; type: SearchKind | null; synthetic: number }>(
    `WITH ${EV()}, ${CONV}
     SELECT ev.cur, CASE WHEN GROUPING(ev.search_type) = 1 THEN NULL ELSE ev.search_type::text END AS type,
            count(*)::int AS searches, count(DISTINCT ev.actor_hash)::int AS searchers,
            count(*) FILTER (WHERE ev.result_count = 0)::int AS zero, count(*) FILTER (WHERE ev.unmet)::int AS unmet,
            count(*) FILTER (WHERE c.clicked)::int AS clicked, count(*) FILTER (WHERE c.carted)::int AS carted,
            count(*) FILTER (WHERE c.purchased)::int AS purchased, count(*) FILTER (WHERE ev.is_synthetic)::int AS synthetic
       FROM ev LEFT JOIN conv c ON c.id = ev.id
      GROUP BY GROUPING SETS ((ev.cur, ev.search_type), (ev.cur))`,
    [w.prev, w.start, w.end, q.scope === 'ALL'],
  );
  const total = (cur: boolean) => rows.find((r) => r.cur === cur && r.type === null);
  const cur = total(true);
  const byType = rows
    .filter((r) => r.cur && r.type)
    .map((r) => ({ type: r.type as SearchKind, rates: rates(r, k) }))
    .filter((r): r is { type: SearchKind; rates: FunnelRates } => r.rates !== null)
    .map((r) => ({ type: r.type, ...r.rates }))
    .sort((a, b) => b.searches - a.searches);
  return {
    k,
    scope: q.scope,
    window: w.info,
    lastRun: await lastRun(),
    simulatedPct: cur ? pct(cur.synthetic, cur.searches) : 0,
    current: cur ? rates(cur, k) : null,
    previous: total(false) ? rates(total(false)!, k) : null,
    byType,
  };
}

interface GroupAgg {
  id: number;
  label: string;
  supply: SupplySnapshot | null;
  searchers: number;
  searches: number;
  zero: number;
  unmet: number;
  unique_unmet: number;
  clicked: number;
  carted: number;
  purchased: number;
  prev: number;
}

async function groupRows(q: DemandQuery, onlyId?: number): Promise<{ w: Win; groups: DemandGroupRow[]; hidden: number }> {
  const k = env.DEMAND_MIN_USERS;
  const w = await windowFor(q.weeks);
  const params: unknown[] = [w.prev, w.start, w.end, q.scope === 'ALL'];
  const idFilter = onlyId !== undefined ? `AND se.cluster_id = $5` : '';
  if (onlyId !== undefined) params.push(onlyId);
  const { rows } = await pool.query<GroupAgg>(
    `WITH ${EV(`AND se.cluster_id IS NOT NULL ${idFilter}`)}, ${CONV}
     SELECT ev.cluster_id AS id, qc.label, qc.attributes -> 'supply' AS supply,
            count(DISTINCT ev.actor_hash) FILTER (WHERE ev.cur)::int AS searchers, count(*) FILTER (WHERE ev.cur)::int AS searches,
            count(*) FILTER (WHERE ev.cur AND ev.result_count = 0)::int AS zero, count(*) FILTER (WHERE ev.cur AND ev.unmet)::int AS unmet,
            count(DISTINCT ev.actor_hash) FILTER (WHERE ev.cur AND ev.unmet)::int AS unique_unmet,
            count(*) FILTER (WHERE ev.cur AND c.clicked)::int AS clicked, count(*) FILTER (WHERE ev.cur AND c.carted)::int AS carted,
            count(*) FILTER (WHERE ev.cur AND c.purchased)::int AS purchased,
            count(DISTINCT ev.actor_hash) FILTER (WHERE NOT ev.cur)::int AS prev
       FROM ev JOIN query_clusters qc ON qc.id = ev.cluster_id AND qc.is_active
       LEFT JOIN conv c ON c.id = ev.id
      GROUP BY 1, 2, 3`,
    params,
  );
  const visible = rows.filter((r) => r.searchers >= k);
  const hidden = rows.filter((r) => r.searchers > 0 && r.searchers < k).length;
  const ids = visible.map((r) => r.id);
  if (!ids.length) return { w, groups: [], hidden };

  // Most common wording per group, only if >= k distinct people typed exactly it.
  const { rows: tops } = await pool.query<{ id: number; query: string }>(
    `SELECT DISTINCT ON (se.cluster_id) se.cluster_id AS id, sq.normalized_query AS query
       FROM search_events se JOIN search_queries sq ON sq.id = se.query_id
      WHERE se.cluster_id = ANY($5::int[]) AND se.created_at >= $1 AND se.created_at < $2 AND ($3 OR NOT se.is_synthetic)
      GROUP BY se.cluster_id, sq.normalized_query
     HAVING count(DISTINCT se.actor_hash) >= $4
      ORDER BY se.cluster_id, count(DISTINCT se.actor_hash) DESC, sq.normalized_query`,
    [w.start, w.end, q.scope === 'ALL', k, ids],
  );
  const topById = new Map(tops.map((t) => [t.id, maskDigits(t.query)]));

  // Weekly series (12 complete weeks) and the last two complete months, from the job's aggregates.
  const { rows: series } = await pool.query<{ id: number; grain: 'WEEK' | 'MONTH'; period: string; n: number }>(
    `SELECT cluster_id AS id, grain::text AS grain, to_char(period_start, 'YYYY-MM-DD') AS period, unique_searchers AS n
       FROM demand_aggregates
      WHERE scope = $1 AND cluster_id = ANY($2::int[])
        AND ((grain = 'WEEK' AND period_start >= $3::date - 84 AND period_start < $3::date)
          OR (grain = 'MONTH' AND period_start >= (date_trunc('month', $3::date) - interval '2 months')::date AND period_start < date_trunc('month', $3::date)::date))`,
    [q.scope, ids, w.endDay],
  );
  const weeks = Array.from({ length: 12 }, (_, i) => shiftDays(w.endDay, -7 * (12 - i)));
  const months = lastMonths(w.endDay, 2);
  const val = (n: number | undefined) => (n === undefined ? 0 : n >= k ? n : null);

  const groups = visible.map((r): DemandGroupRow => {
    const t = trendStatus(r.searchers, r.prev, k);
    const s = series.filter((x) => x.id === r.id);
    return {
      id: r.id,
      label: r.label,
      topQuery: topById.get(r.id) ?? null,
      searchers: r.searchers,
      searches: r.searches,
      zeroResultPct: pct(r.zero, r.searches),
      unmetPct: pct(r.unmet, r.searches),
      unmetSearchers: r.unique_unmet >= k ? r.unique_unmet : null,
      clickPct: pct(r.clicked, r.searches),
      cartPct: pct(r.carted, r.searches),
      purchasePct: pct(r.purchased, r.searches),
      previousSearchers: r.prev >= k ? r.prev : null,
      // A change from a withheld (< k) base would reveal it, so only the direction is kept then.
      changePct: r.prev >= k ? t.changePct : null,
      trend: t.status,
      trendP: r.prev >= k ? t.p : null,
      weekly: weeks.map((week) => ({ week, searchers: val(s.find((x) => x.grain === 'WEEK' && x.period === week)?.n) })),
      monthly: months.map((month) => ({ month, searchers: val(s.find((x) => x.grain === 'MONTH' && x.period === month)?.n) })),
      supply: r.supply,
    };
  });
  groups.sort((a, b) => b.searchers - a.searchers || a.label.localeCompare(b.label));
  return { w, groups, hidden };
}

function shiftDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function lastMonths(endDay: string, n: number): string[] {
  const d = new Date(`${endDay.slice(0, 7)}-01T00:00:00Z`);
  return Array.from({ length: n }, (_, i) => {
    const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - (n - i), 1));
    return m.toISOString().slice(0, 10);
  });
}

async function attributes(q: DemandQuery): Promise<DemandAttributesResponse> {
  const k = env.DEMAND_MIN_USERS;
  const w = await windowFor(q.weeks);
  const all = q.scope === 'ALL';
  const { rows: searched } = await pool.query<{ dim: string; value: string; searchers: number; unmet: number; total: number }>(
    `WITH ev AS (
       SELECT se.actor_hash, search_is_unmet(se.search_type, se.result_count, se.filters) AS unmet,
              CASE WHEN se.search_type = 'KEYWORD' THEN sq.attributes ELSE se.filters END AS a
         FROM search_events se LEFT JOIN search_queries sq ON sq.id = se.query_id
        WHERE se.created_at >= $1 AND se.created_at < $2 AND ($3 OR NOT se.is_synthetic)),
     t AS (SELECT count(DISTINCT actor_hash)::int AS total FROM ev)
     SELECT d.dim, v.value, count(DISTINCT ev.actor_hash)::int AS searchers,
            count(DISTINCT ev.actor_hash) FILTER (WHERE ev.unmet)::int AS unmet, (SELECT total FROM t) AS total
       FROM ev CROSS JOIN (VALUES ('materials'), ('patterns'), ('colours')) AS d(dim)
       CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(ev.a -> d.dim) = 'array' THEN ev.a -> d.dim ELSE '[]' END) AS v(value)
      GROUP BY 1, 2`,
    [w.start, w.end, all],
  );
  const { rows: bought } = await pool.query<{ dim: string; value: string; buyers: number; total: number }>(
    `WITH p AS (
       SELECT pe.actor_hash, pr.material, pr.pattern, v.colour_family
         FROM product_events pe JOIN products pr ON pr.id = pe.product_id
         LEFT JOIN product_variants v ON v.id = pe.variant_id
        WHERE pe.event_type = 'PURCHASE' AND pe.created_at >= $1 AND pe.created_at < $2 AND ($3 OR NOT pe.is_synthetic)),
     t AS (SELECT count(DISTINCT actor_hash)::int AS total FROM p)
     SELECT 'materials' AS dim, material AS value, count(DISTINCT actor_hash)::int AS buyers, (SELECT total FROM t) AS total FROM p GROUP BY 2
     UNION ALL SELECT 'patterns', pattern, count(DISTINCT actor_hash)::int, (SELECT total FROM t) FROM p GROUP BY 2
     UNION ALL SELECT 'colours', colour_family, count(DISTINCT actor_hash)::int, (SELECT total FROM t) FROM p WHERE colour_family IS NOT NULL GROUP BY 2`,
    [w.start, w.end, all],
  );
  const build = (dim: string): AttributeRow[] => {
    const values = new Set([...searched.filter((r) => r.dim === dim).map((r) => r.value), ...bought.filter((r) => r.dim === dim).map((r) => r.value)]);
    return [...values]
      .map((value) => {
        const s = searched.find((r) => r.dim === dim && r.value === value);
        const b = bought.find((r) => r.dim === dim && r.value === value);
        const sOk = s && s.searchers >= k;
        const bOk = b && b.buyers >= k && b.total >= k;
        return {
          value,
          searchers: sOk ? s.searchers : null,
          searchSharePct: sOk ? pct(s.searchers, s.total) : null,
          unmetPct: sOk ? pct(s.unmet, s.searchers) : null,
          buyers: bOk ? b.buyers : null,
          purchaseSharePct: bOk ? pct(b.buyers, b.total) : null,
        };
      })
      .filter((r) => r.searchers !== null || r.buyers !== null)
      .sort((a, b) => (b.searchers ?? 0) - (a.searchers ?? 0) || (b.buyers ?? 0) - (a.buyers ?? 0));
  };
  const { rows: cats } = await pool.query<{ category: string; buyers: number; purchases: number; after_search: number }>(
    `SELECT coalesce(parent.name, c.name) AS category, count(DISTINCT pe.actor_hash)::int AS buyers, count(*)::int AS purchases,
            count(*) FILTER (WHERE pe.search_event_id IS NOT NULL)::int AS after_search
       FROM product_events pe JOIN products p ON p.id = pe.product_id JOIN categories c ON c.id = p.category_id
       LEFT JOIN categories parent ON parent.id = c.parent_id
      WHERE pe.event_type = 'PURCHASE' AND pe.created_at >= $1 AND pe.created_at < $2 AND ($3 OR NOT pe.is_synthetic)
      GROUP BY 1 HAVING count(DISTINCT pe.actor_hash) >= $4 ORDER BY 2 DESC, 1`,
    [w.start, w.end, all, k],
  );
  return {
    k,
    window: w.info,
    materials: build('materials'),
    patterns: build('patterns'),
    colours: build('colours'),
    categories: cats.map((c) => ({ category: c.category, buyers: c.buyers, purchases: c.purchases, afterSearchPct: pct(c.after_search, c.purchases) })),
  };
}

async function opportunities(q: DemandQuery): Promise<DemandOpportunitiesResponse> {
  const { rows } = await pool.query<{ id: number; group_id: number; label: string; kind: DemandOpportunity['kind']; score: string; summary: string; summary_source: 'TEMPLATE' | 'LLM'; evidence: DemandOpportunity['evidence']; created_at: Date }>(
    `SELECT o.id, o.cluster_id AS group_id, qc.label, o.kind, o.score, o.summary, o.summary_source, o.evidence, o.created_at
       FROM demand_opportunities o JOIN query_clusters qc ON qc.id = o.cluster_id
      WHERE o.scope = $1 AND (o.evidence ->> 'searchers')::int >= $2
      ORDER BY o.score DESC, o.id`,
    [q.scope, env.DEMAND_MIN_USERS],
  );
  return {
    k: env.DEMAND_MIN_USERS,
    scope: q.scope,
    run: await lastRun(true),
    opportunities: rows.map((r) => ({
      id: Number(r.id), groupId: r.group_id, label: r.label, kind: r.kind, score: Number(r.score), summary: r.summary,
      summarySource: r.summary_source, evidence: r.evidence, createdAt: r.created_at.toISOString(),
    })),
  };
}

async function groupDetail(id: number, q: DemandQuery): Promise<DemandGroupDetail> {
  const k = env.DEMAND_MIN_USERS;
  const { w, groups } = await groupRows(q, id);
  const group = groups[0];
  if (!group) throw errors.notFound('No demand group with enough searchers in this period');
  const all = q.scope === 'ALL';
  const { rows: attrRows } = await pool.query<{ attributes: Record<string, string[]> }>(`SELECT attributes FROM query_clusters WHERE id = $1`, [id]);
  const a = attrRows[0]?.attributes ?? {};
  const { rows: phr } = await pool.query<{ query: string; searchers: number }>(
    `SELECT sq.normalized_query AS query, count(DISTINCT se.actor_hash)::int AS searchers
       FROM search_events se JOIN search_queries sq ON sq.id = se.query_id
      WHERE se.cluster_id = $1 AND se.created_at >= $2 AND se.created_at < $3 AND ($4 OR NOT se.is_synthetic)
      GROUP BY 1 HAVING count(DISTINCT se.actor_hash) >= $5 ORDER BY 2 DESC, 1 LIMIT 10`,
    [id, w.start, w.end, all, k],
  );
  const { rows: fac } = await pool.query<{ facet: 'colours' | 'usage'; value: string; searchers: number }>(
    `SELECT f.facet, v.value, count(DISTINCT se.actor_hash)::int AS searchers
       FROM search_events se LEFT JOIN search_queries sq ON sq.id = se.query_id
      CROSS JOIN (VALUES ('colours'), ('usage')) AS f(facet)
      CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(CASE WHEN se.search_type = 'KEYWORD' THEN sq.attributes -> f.facet ELSE se.filters -> f.facet END, '[]')) AS v(value)
      WHERE se.cluster_id = $1 AND se.created_at >= $2 AND se.created_at < $3 AND ($4 OR NOT se.is_synthetic)
      GROUP BY 1, 2 HAVING count(DISTINCT se.actor_hash) >= $5 ORDER BY 1, 3 DESC, 2`,
    [id, w.start, w.end, all, k],
  );
  const list = (key: string) => (Array.isArray(a[key]) ? a[key] : []);
  return {
    k,
    window: w.info,
    group,
    attributes: { names: list('names'), materials: list('materials'), patterns: list('patterns'), properties: list('properties'), residual: list('residual'), usage: list('usage'), colours: list('colours') },
    phrasings: phr.map((p) => ({ query: maskDigits(p.query), searchers: p.searchers })),
    facets: {
      colours: fac.filter((f) => f.facet === 'colours').map(({ value, searchers }) => ({ value, searchers })),
      usage: fac.filter((f) => f.facet === 'usage').map(({ value, searchers }) => ({ value, searchers })),
    },
  };
}

export function demandRouter(): Router {
  const r = Router();
  const adminOnly = [authenticate, requireRole('ADMIN')];

  r.get('/admin/demand/overview', ...adminOnly, async (req, res) => {
    res.json(await overview(demandQuerySchema.parse(req.query)));
  });

  r.get('/admin/demand/groups', ...adminOnly, async (req, res) => {
    const { w, groups, hidden } = await groupRows(demandQuerySchema.parse(req.query));
    const body: DemandGroupsResponse = { k: env.DEMAND_MIN_USERS, window: w.info, groups, hiddenGroups: hidden };
    res.json(body);
  });

  r.get('/admin/demand/groups/:id', ...adminOnly, async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    res.json(await groupDetail(id, demandQuerySchema.parse(req.query)));
  });

  r.get('/admin/demand/attributes', ...adminOnly, async (req, res) => {
    res.json(await attributes(demandQuerySchema.parse(req.query)));
  });

  r.get('/admin/demand/opportunities', ...adminOnly, async (req, res) => {
    res.json(await opportunities(demandQuerySchema.parse(req.query)));
  });

  r.post('/admin/demand/recompute', ...adminOnly, async (req, res) => {
    const out = await aiRequest<Record<string, unknown>>('/v1/demand/run', {
      method: 'POST',
      json: {},
      timeoutMs: 120_000,
      unavailableMessage: 'Recomputing needs the AI service (or a run is already in progress). The last results are still shown.',
    });
    await writeAudit(pool, { actorUserId: req.auth!.userId, actorRole: 'ADMIN', action: 'DEMAND_RECOMPUTE', entityType: 'demand_run', entityId: String(out.runId ?? ''), after: out, ip: req.ip ?? null });
    res.json({ run: await lastRun() });
  });

  return r;
}
