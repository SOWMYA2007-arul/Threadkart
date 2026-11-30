"""Database access for forecasting: history from orders, product profiles, weekly series.

`sales_daily` holds one row per variant and day, with `source`:
  ORDERS     rebuilt from paid, non-cancelled order lines (swatches excluded) on every run;
  SYNTHETIC  written only by `python -m forecasting.synth`, for development and demos.
The two are never mixed in one series: a run uses one source and records which (`uses_synthetic`).
Weeks run Monday-Sunday in Asia/Kolkata, like the demand dashboard.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta

import numpy as np

from .calendar import week_start

TZ = "Asia/Kolkata"

REFRESH_ORDERS_SQL = f"""
WITH lines AS (
  SELECT oi.variant_id, (coalesce(o.confirmed_at, o.placed_at) AT TIME ZONE '{TZ}')::date AS day,
         sum(oi.quantity) AS qty, sum(oi.line_subtotal) AS revenue
    FROM order_items oi
    JOIN seller_orders so ON so.id = oi.seller_order_id
    JOIN orders o ON o.id = so.order_id
   WHERE oi.variant_id IS NOT NULL AND NOT oi.is_swatch AND so.status NOT IN ('PENDING', 'CANCELLED')
   GROUP BY 1, 2)
INSERT INTO sales_daily (variant_id, sale_date, source, quantity_sold, revenue, avg_unit_price)
SELECT variant_id, day, 'ORDERS', qty, revenue, round(revenue / nullif(qty, 0), 2) FROM lines
ON CONFLICT (variant_id, sale_date, source) DO UPDATE
   SET quantity_sold = EXCLUDED.quantity_sold, revenue = EXCLUDED.revenue, avg_unit_price = EXCLUDED.avg_unit_price
"""

PROFILE_SQL = """
SELECT p.id::text, p.seller_id::text, p.material, coalesce(parent.name, c.name) AS category, p.price_unit::text,
       p.created_at::date,
       coalesce((SELECT min(v.base_price) FROM product_variants v WHERE v.product_id = p.id AND v.is_active), 0)::float8 AS price,
       coalesce((SELECT sum(greatest(i.quantity_on_hand - i.quantity_reserved, 0)) FROM product_variants v JOIN inventory i ON i.variant_id = v.id
                  WHERE v.product_id = p.id AND v.is_active), 0)::float8 AS stock,
       coalesce((SELECT array_agg(v.id::text ORDER BY v.sku) FROM product_variants v WHERE v.product_id = p.id AND v.is_active), '{}') AS variants
  FROM products p
  JOIN sellers s ON s.id = p.seller_id AND s.status = 'APPROVED'
  JOIN categories c ON c.id = p.category_id LEFT JOIN categories parent ON parent.id = c.parent_id
 WHERE p.status = 'ACTIVE'
 ORDER BY p.id
"""


@dataclass
class Profile:
    product_id: str
    seller_id: str
    material: str
    category: str
    unit: str            # METRE | PIECE | SET
    created: date
    price: float         # current lowest variant price per unit
    stock: float         # available now, all active variants, in `unit`
    variants: list[str]


@dataclass
class Series:
    """Weekly history of one product (oldest first)."""

    profile: Profile
    weeks: list[date]
    qty: np.ndarray                  # units sold per week
    price: np.ndarray                # average selling price per unit (nan if no sales)
    stockout_days: np.ndarray        # days in the week with no stock (synthetic history only)
    extra: dict = field(default_factory=dict)


def refresh_orders(conn) -> int:
    conn.execute("DELETE FROM sales_daily WHERE source = 'ORDERS'")
    return conn.execute(REFRESH_ORDERS_SQL).rowcount


def profiles(conn) -> list[Profile]:
    return [Profile(*r[:5], r[5], float(r[6]), float(r[7]), list(r[8])) for r in conn.execute(PROFILE_SQL).fetchall()]


def history_stats(conn) -> dict[str, dict]:
    rows = conn.execute(
        """SELECT source::text, count(DISTINCT v.product_id)::int, min(sale_date), max(sale_date)
             FROM sales_daily sd JOIN product_variants v ON v.id = sd.variant_id
            WHERE sd.quantity_sold > 0 GROUP BY 1"""
    ).fetchall()
    return {s: {"products": n, "from": a, "to": b, "weeks": ((b - a).days // 7 + 1) if a else 0} for s, n, a, b in rows}


def weekly_series(conn, source: str, profs: list[Profile], end_week: date) -> list[Series]:
    """Weekly totals per product up to (not including) `end_week`, zero-filled from the first sale."""
    rows = conn.execute(
        """SELECT v.product_id::text, date_trunc('week', sd.sale_date)::date AS wk,
                   sum(sd.quantity_sold)::float8, sum(sd.revenue)::float8,
                   count(DISTINCT sd.sale_date) FILTER (WHERE sd.stock_on_hand IS NOT NULL AND sd.stock_on_hand <= 0)::int
              FROM sales_daily sd JOIN product_variants v ON v.id = sd.variant_id
             WHERE sd.source = %s AND sd.sale_date < %s
             GROUP BY 1, 2""",
        (source, end_week),
    ).fetchall()
    by: dict[str, dict[date, tuple[float, float, int]]] = defaultdict(dict)
    for pid, wk, q, rev, so in rows:
        by[pid][wk] = (q, rev, so)
    out = []
    for p in profs:
        h = by.get(p.product_id)
        if not h:
            continue
        first = min(h)
        weeks = []
        w = first
        while w < end_week:
            weeks.append(w)
            w += timedelta(weeks=1)
        q = np.array([h.get(w, (0.0, 0.0, 0))[0] for w in weeks])
        rev = np.array([h.get(w, (0.0, 0.0, 0))[1] for w in weeks])
        price = np.where(q > 0, rev / np.where(q > 0, q, 1), np.nan)
        so = np.array([h.get(w, (0.0, 0.0, 0))[2] for w in weeks], dtype=float)
        out.append(Series(p, weeks, q, price, so))
    return out


def current_week(today: date) -> date:
    """Forecasts start with the current (incomplete) week excluded: history ends at the last complete week."""
    return week_start(today)
