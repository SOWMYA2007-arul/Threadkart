"""The demand-intelligence job: group searches, aggregate demand per week/month, find sourcing opportunities.

Runs every DEMAND_INTERVAL_MINUTES inside the AI service and on demand (admin "Recompute now").
Each run:
  1. groups every distinct keyword query (and assistant request) into demand groups (grouping.py) and
     writes the group of each search event;
  2. recomputes weekly and monthly aggregates, for real events only and real + simulated, with a trend
     test per period (stats.py);
  3. for the last DEMAND_WINDOW_WEEKS complete weeks, scores sourcing opportunities against current
     supply (opportunities.py, supply.py), keeping only groups with >= DEMAND_MIN_USERS distinct searchers.

Weeks run Monday-Sunday in DEMAND_TIMEZONE. Only complete weeks are used for the window, so published
numbers change once a week (this also limits "differencing" between overlapping windows).
"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections import defaultdict
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from psycopg.types.json import Jsonb

from .grouping import Group, group_hybrid
from .opportunities import ClusterWindow, Market, build
from .parse import label_for, parse_filters, parse_query
from .stats import trend
from .supply import SUPPLY_SQL, product_tokens, supply_for

log = logging.getLogger("ai.demand")

ASSISTANT_SIG = """jsonb_build_object('materials', coalesce(filters->'materials', '[]'), 'patterns', coalesce(filters->'patterns', '[]'),
  'keywords', coalesce(filters->'keywords', '[]'), 'colours', coalesce(filters->'colours', '[]'),
  'usage', coalesce(filters->'usage', '[]'), 'occasions', coalesce(filters->'occasions', '[]'))"""

CONV_CTE = """conv AS (
  SELECT pe.search_event_id AS id, bool_or(pe.event_type = 'VIEW') AS clicked,
         bool_or(pe.event_type = 'CART_ADD') AS carted, bool_or(pe.event_type = 'PURCHASE') AS purchased
    FROM product_events pe
   WHERE pe.search_event_id IS NOT NULL AND (%(all)s OR NOT pe.is_synthetic)
   GROUP BY 1)"""


def week_start(d: date) -> date:
    return d - timedelta(days=d.weekday())


CLUSTER_METHOD_MAX = 40  # query_clusters.method is VARCHAR(40) (migration 0007)


def cluster_method(grouping: str) -> str:
    """The grouping label stored in query_clusters.method, which holds at most 40 characters.

    Sentence-model names can be longer ("hybrid/paraphrase-multilingual-minilm-l12-v2" is 44), which made
    every run with searches fail. Such labels are stored as "hybrid/semantic"; the full name stays in
    demand_runs.method (JSONB, no length limit), so nothing is lost. Short labels are stored unchanged.
    """
    if len(grouping) <= CLUSTER_METHOD_MAX:
        return grouping
    short = f"{grouping.split('/', 1)[0]}/semantic"
    return short if len(short) <= CLUSTER_METHOD_MAX else grouping[:CLUSTER_METHOD_MAX]


class DemandJob:
    def __init__(self, pool, min_users: int = 5, window_weeks: int = 4, tz: str = "Asia/Kolkata", embedder=None, summariser=None, clock=None):
        self.pool = pool
        self.k = min_users
        self.window_weeks = window_weeks
        self.tz = ZoneInfo(tz)
        self.tz_name = tz
        self.embedder = embedder
        self.summariser = summariser
        self.clock = clock or (lambda: datetime.now(self.tz))
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.last: dict | None = None

    @property
    def method(self) -> dict:
        return {
            "grouping": f"hybrid/{self.embedder.name}" if self.embedder else "hybrid/lexicon",
            "minUsers": self.k,
            "windowWeeks": self.window_weeks,
            "timezone": self.tz_name,
            "summaries": getattr(self.summariser, "model", None) or "template",
        }

    # ------------------------------------------------------------------ scheduling
    def start(self, interval_minutes: float, first_delay_s: float = 15.0) -> None:
        if interval_minutes <= 0 or self._thread:
            return

        def loop():
            if self._stop.wait(first_delay_s):
                return
            while not self._stop.is_set():
                try:
                    self.run()
                except Exception:  # logged in run(); keep the loop alive
                    pass
                self._stop.wait(interval_minutes * 60)

        self._thread = threading.Thread(target=loop, name="demand-job", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    # ------------------------------------------------------------------ run
    def run(self, wait_s: float = 120.0) -> dict:
        """Runs now; if a run is already in progress, waits for it and returns its result instead."""
        if not self._lock.acquire(blocking=False):
            if not self._lock.acquire(timeout=wait_s):
                return {"status": "BUSY"}
            self._lock.release()
            return {**(self.last or {}), "joined": True}
        t0 = time.monotonic()
        run_id = None
        try:
            with self.pool.connection() as conn:
                run_id = conn.execute("INSERT INTO demand_runs (method) VALUES (%s) RETURNING id", (Jsonb(self.method),)).fetchone()[0]
            stats: dict = {}
            with self.pool.connection() as conn:
                with conn.transaction():
                    stats.update(self.assign(conn))
                with conn.transaction():
                    stats.update(self.aggregate(conn))
                with conn.transaction():
                    stats.update(self.opportunities(conn, run_id))
            stats["seconds"] = round(time.monotonic() - t0, 2)
            with self.pool.connection() as conn:
                conn.execute("UPDATE demand_runs SET status = 'OK', finished_at = now(), stats = %s WHERE id = %s", (Jsonb(stats), run_id))
            self.last = {"status": "OK", "runId": run_id, **stats}
            log.info("demand run %s: %s", run_id, stats)
            return self.last
        except Exception as err:
            log.exception("demand run failed")
            if run_id is not None:
                with self.pool.connection() as conn:
                    conn.execute("UPDATE demand_runs SET status = 'FAILED', finished_at = now(), error = %s WHERE id = %s", (str(err)[:500], run_id))
            self.last = {"status": "FAILED", "runId": run_id, "error": str(err)[:200]}
            raise
        finally:
            self._lock.release()

    # ------------------------------------------------------------------ 1. grouping
    def assign(self, conn) -> dict:
        rows = conn.execute(
            """SELECT sq.id, sq.normalized_query, count(DISTINCT se.actor_hash)::int
                 FROM search_queries sq JOIN search_events se ON se.query_id = sq.id
                GROUP BY sq.id"""
        ).fetchall()
        g = group_hybrid([(q, float(w)) for _, q, w in rows], self.embedder)
        groups: dict[str, Group] = dict(g.groups)

        sigs = conn.execute(
            f"SELECT DISTINCT {ASSISTANT_SIG} FROM search_events WHERE search_type = 'ASSISTANT'"
        ).fetchall()
        sig_key: dict[str, str] = {}
        for (sig,) in sigs:
            p = parse_filters(sig)
            key = g.redirect.get(p.key, p.key)
            if not key:
                continue
            sig_key[json.dumps(sig, sort_keys=True)] = key
            if key not in groups:
                grp = Group(key, p)
                grp.queries[label_for(p).lower()] += 0
                groups[key] = grp

        ids: dict[str, int] = {}
        for key, grp in groups.items():
            rep = grp.top_query if grp.queries else label_for(grp.parsed).lower()
            (cid,) = conn.execute(
                """INSERT INTO query_clusters (label, representative_query, attributes, cluster_key, method, is_active, updated_at)
                   VALUES (%s, %s, %s, %s, %s, true, now())
                   ON CONFLICT (cluster_key) DO UPDATE SET label = EXCLUDED.label, representative_query = EXCLUDED.representative_query,
                       attributes = query_clusters.attributes || EXCLUDED.attributes, method = EXCLUDED.method, is_active = true, updated_at = now()
                   RETURNING id""",
                (label_for(grp.parsed), rep[:200], Jsonb(grp.parsed.attributes), key, cluster_method(self.method["grouping"])),
            ).fetchone()
            ids[key] = cid
        conn.execute("UPDATE query_clusters SET is_active = false WHERE NOT (cluster_key = ANY(%s))", (list(ids),))

        # Per-query attributes (incl. facets) and group.
        qids, cids, attrs = [], [], []
        for qid, q, _ in rows:
            qids.append(qid)
            cids.append(ids.get(g.assignment.get(q, "")))
            attrs.append(json.dumps(parse_query(q).attributes))
        if qids:
            conn.execute(
                """UPDATE search_queries sq SET cluster_id = v.cid, attributes = v.attrs::jsonb
                     FROM unnest(%s::bigint[], %s::int[], %s::text[]) AS v(qid, cid, attrs) WHERE sq.id = v.qid""",
                (qids, cids, attrs),
            )
        conn.execute(
            """UPDATE search_events se SET cluster_id = sq.cluster_id FROM search_queries sq
                WHERE se.query_id = sq.id AND se.cluster_id IS DISTINCT FROM sq.cluster_id"""
        )
        if sig_key:
            conn.execute(
                f"""UPDATE search_events se SET cluster_id = v.cid
                      FROM unnest(%s::text[], %s::int[]) AS v(sig, cid)
                     WHERE se.search_type = 'ASSISTANT' AND {ASSISTANT_SIG.replace('filters', 'se.filters')} = v.sig::jsonb
                       AND se.cluster_id IS DISTINCT FROM v.cid""",
                (list(sig_key), [ids[k] for k in sig_key.values()]),
            )
        unclassified = sum(1 for _, q, _ in rows if not g.assignment.get(q))
        return {"queries": len(rows), "groups": len(ids), "unclassifiedQueries": unclassified, "grouping": g.method}

    # ------------------------------------------------------------------ 2. aggregates
    def aggregate(self, conn) -> dict:
        today = self.clock().date()
        n = 0
        for grain, back, prev_n in (("WEEK", timedelta(weeks=30), 4), ("MONTH", timedelta(days=400), 1)):
            since = (week_start(today) if grain == "WEEK" else today.replace(day=1)) - back
            for scope in ("REAL", "ALL"):
                rows = conn.execute(
                    f"""WITH ev AS (
                          SELECT se.id, se.cluster_id, se.actor_hash, se.result_count,
                                 date_trunc(%(grain)s, se.created_at AT TIME ZONE %(tz)s)::date AS period,
                                 search_is_unmet(se.search_type, se.result_count, se.filters) AS unmet
                            FROM search_events se
                           WHERE se.cluster_id IS NOT NULL AND se.created_at >= %(since)s AND (%(all)s OR NOT se.is_synthetic)
                        ), {CONV_CTE}
                        SELECT ev.cluster_id, ev.period, count(*)::int, count(DISTINCT ev.actor_hash)::int,
                               count(*) FILTER (WHERE ev.result_count = 0)::int, count(*) FILTER (WHERE ev.unmet)::int,
                               count(DISTINCT ev.actor_hash) FILTER (WHERE ev.unmet)::int,
                               count(*) FILTER (WHERE c.clicked)::int, count(*) FILTER (WHERE c.carted)::int, count(*) FILTER (WHERE c.purchased)::int
                          FROM ev LEFT JOIN conv c ON c.id = ev.id
                         GROUP BY 1, 2""",
                    {"grain": grain.lower(), "tz": self.tz_name, "since": since, "all": scope == "ALL"},
                ).fetchall()
                conn.execute("DELETE FROM demand_aggregates WHERE grain = %s AND scope = %s", (grain, scope))
                by_cluster: dict[int, dict[date, tuple]] = defaultdict(dict)
                for r in rows:
                    by_cluster[r[0]][r[1]] = r
                out = []
                for cid, periods in by_cluster.items():
                    timeline = self._periods(grain, min(periods), max(periods))
                    counts = {p: periods[p][3] if p in periods else 0 for p in timeline}
                    for i, p in enumerate(timeline):
                        if p not in periods:
                            continue
                        _, _, searches, uniq, zero, unmet, uunmet, clicked, carted, bought = periods[p]
                        prev = [counts[q] for q in timeline[max(0, i - prev_n) : i]]
                        t = trend(uniq, prev, self.k)
                        score = uniq * (1 + 0.5 * clicked / searches + carted / searches + 2 * bought / searches)
                        out.append((grain, p, cid, scope, searches, uniq, zero, unmet, uunmet, clicked, carted, bought, round(score, 4), t.change_pct, t.p_value))
                if out:
                    with conn.cursor() as cur:
                        cur.executemany(
                            """INSERT INTO demand_aggregates (grain, period_start, cluster_id, scope, search_count, unique_searchers, zero_result_count,
                                   unmet_count, unique_unmet, click_count, cart_count, purchase_count, demand_score, trend_change_pct, trend_p)
                               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                            out,
                        )
                n += len(out)
        return {"aggregateRows": n}

    @staticmethod
    def _periods(grain: str, first: date, last: date) -> list[date]:
        out, p = [], first
        while p <= last:
            out.append(p)
            if grain == "WEEK":
                p += timedelta(weeks=1)
            else:
                p = (p.replace(day=28) + timedelta(days=4)).replace(day=1)
        return out

    # ------------------------------------------------------------------ 3. opportunities
    def window(self) -> tuple[datetime, datetime, datetime]:
        """[start, end) of the last complete weeks, and the start of the equally long window before it."""
        end_day = week_start(self.clock().date())
        start_day = end_day - timedelta(weeks=self.window_weeks)
        prev_day = start_day - timedelta(weeks=self.window_weeks)
        f = lambda d: datetime(d.year, d.month, d.day, tzinfo=self.tz)  # noqa: E731
        return f(start_day), f(end_day), f(prev_day)

    def opportunities(self, conn, run_id: int) -> dict:
        start, end, prev_start = self.window()
        products = [product_tokens(r) for r in conn.execute(SUPPLY_SQL).fetchall()]
        total = 0
        for scope in ("REAL", "ALL"):
            params = {"start": start, "end": end, "prev": prev_start, "all": scope == "ALL", "k": self.k}
            rows = conn.execute(
                f"""WITH ev AS (
                      SELECT se.id, se.cluster_id, se.actor_hash, se.result_count, se.created_at >= %(start)s AS cur,
                             search_is_unmet(se.search_type, se.result_count, se.filters) AS unmet
                        FROM search_events se
                       WHERE se.cluster_id IS NOT NULL AND se.created_at >= %(prev)s AND se.created_at < %(end)s AND (%(all)s OR NOT se.is_synthetic)
                    ), {CONV_CTE}
                    SELECT ev.cluster_id, qc.cluster_key, qc.label,
                           count(DISTINCT ev.actor_hash) FILTER (WHERE cur)::int, count(*) FILTER (WHERE cur)::int,
                           count(*) FILTER (WHERE cur AND ev.result_count = 0)::int, count(*) FILTER (WHERE cur AND ev.unmet)::int,
                           count(DISTINCT ev.actor_hash) FILTER (WHERE cur AND ev.unmet)::int,
                           count(*) FILTER (WHERE cur AND c.clicked)::int, count(*) FILTER (WHERE cur AND c.carted)::int,
                           count(*) FILTER (WHERE cur AND c.purchased)::int,
                           count(DISTINCT ev.actor_hash) FILTER (WHERE NOT cur)::int
                      FROM ev JOIN query_clusters qc ON qc.id = ev.cluster_id AND qc.is_active
                      LEFT JOIN conv c ON c.id = ev.id
                     GROUP BY 1, 2, 3""",
                params,
            ).fetchall()
            facets = self._facets(conn, params)
            clusters = []
            for cid, key, label, uniq, searches, zero, unmet, uunmet, clicked, carted, bought, prev in rows:
                if uniq < self.k:
                    continue  # k-anonymity: never reason about (or publish) small groups
                t = trend(uniq, [prev], self.k)
                clusters.append(ClusterWindow(cid, key, label, uniq, searches, zero, unmet, uunmet, clicked, carted, bought, prev,
                                              t.status, t.change_pct, t.p_value, facets.get(cid, {})))
            all_searches = sum(c.searches for c in clusters)
            all_clicked = sum(c.clicked for c in clusters)
            market = Market(all_clicked / all_searches if all_searches else 0.0, sum(c.carted for c in clusters) / all_clicked if all_clicked else 0.0)
            supply = supply_for({c.cluster_id: c.key for c in clusters}, products)
            if scope == "ALL":  # supply is scope-independent: store it on the group for the dashboard
                for cid, s in supply.items():
                    conn.execute("UPDATE query_clusters SET attributes = attributes || %s WHERE id = %s",
                                 (Jsonb({"supply": {"listings": s.listings, "inStock": s.in_stock, "lowStock": s.low_stock, "sellers": s.sellers}}), cid))
            opps = build(clusters, supply, market, self.window_weeks)
            if self.summariser is not None:
                self.summariser.apply(opps, {c.cluster_id: c.label for c in clusters})
            conn.execute("DELETE FROM demand_opportunities WHERE scope = %s", (scope,))
            with conn.cursor() as cur:
                cur.executemany(
                    """INSERT INTO demand_opportunities (run_id, scope, cluster_id, kind, score, evidence, summary, summary_source)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
                    [(run_id, scope, o.cluster_id, o.kind, o.score, Jsonb(o.evidence), o.summary, o.summary_source) for o in opps],
                )
            total += len(opps)
        return {"opportunities": total, "window": {"from": start.date().isoformat(), "to": (end - timedelta(days=1)).date().isoformat()}}

    def _facets(self, conn, params: dict) -> dict[int, dict[str, list[tuple[str, int]]]]:
        """Colours and garments mentioned within each group, only values used by >= k distinct people."""
        rows = conn.execute(
            """SELECT se.cluster_id, f.facet, v.value, count(DISTINCT se.actor_hash)::int AS n
                 FROM search_events se LEFT JOIN search_queries sq ON sq.id = se.query_id
                 CROSS JOIN (VALUES ('colours'), ('usage')) AS f(facet)
                 CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(
                     CASE WHEN se.search_type = 'KEYWORD' THEN sq.attributes -> f.facet ELSE se.filters -> f.facet END, '[]')) AS v(value)
                WHERE se.cluster_id IS NOT NULL AND se.created_at >= %(start)s AND se.created_at < %(end)s AND (%(all)s OR NOT se.is_synthetic)
                GROUP BY 1, 2, 3 HAVING count(DISTINCT se.actor_hash) >= %(k)s
                ORDER BY 1, 2, 4 DESC""",
            params,
        ).fetchall()
        out: dict[int, dict[str, list[tuple[str, int]]]] = defaultdict(lambda: defaultdict(list))
        for cid, facet, value, n in rows:
            out[cid][facet].append((value, n))
        return out
