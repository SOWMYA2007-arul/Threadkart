"""Clearly labelled SYNTHETIC sales history for developing and demonstrating forecasting.

    python -m forecasting.synth                 # 2 years of daily history for every active variant
    python -m forecasting.synth --days 540 --seed 7
    python -m forecasting.synth --reset         # only delete synthetic rows

ThreadKart is new, so there is no real sales history to learn from. These rows go to
sales_daily with source = 'SYNTHETIC'; real order history (source = 'ORDERS') is never touched,
the two are never mixed in one model run, and every chart says when it is based on simulated data.
Refuses to run when NODE_ENV=production.

What the simulator puts in (so results can be read honestly; the models' features describe some of
these mechanisms, so accuracy on this data overstates accuracy on real shoppers):
  * weekly base demand sized from each listing's current stock (5-26 weeks of cover; 15% slow movers),
    so the demo shows a realistic mix of stock-out risk;
  * day-of-week pattern (weekends busier);
  * festivals: fabric bought 0-3 weeks ahead of Diwali, Navratri, Raksha Bandhan, Eid, Holi,
    strongest for silk and ethnic categories;
  * wedding seasons (silk, velvet, brocade), summer (cotton, linen), winter (wool, velvet);
  * slow trend per product, random level drift;
  * price: yearly inflation by fibre, 3-5 short promotions a year (10-25% off) with price elasticity -1.5;
  * lumpy orders (most 1-6 m or 1-2 pieces, occasional wholesale 20-60 m), Gamma-Poisson noise;
  * stock: restocked with a 1-3 week lead time; sales stop when stock runs out (censored demand).
"""

from __future__ import annotations

import argparse
import io
import math
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import numpy as np

from .calendar import FESTIVALS, in_wedding_season, season, week_start
from .data import Profile

INFLATION = {"COTTON": 0.06, "SILK": 0.05, "LINEN": 0.05, "WOOL": 0.04, "VISCOSE": 0.03, "POLYESTER": 0.02}
FESTIVE = {"SILK": 1.4, "BLEND": 0.6, "VISCOSE": 0.5, "COTTON": 0.45, "POLYESTER": 0.35, "LINEN": 0.25, "WOOL": 0.3}
FESTIVAL_WEIGHT = {"diwali": 1.0, "navratri": 0.55, "raksha_bandhan": 0.35, "eid": 0.4, "holi": 0.2}
ETHNIC_CATEGORIES = ("Saree Materials", "Dress Materials", "Embroidered Fabrics", "Printed Fabrics")


@dataclass
class DailyRow:
    variant_id: str
    day: date
    qty: float
    revenue: float
    price: float
    stock: float


def _festival_boost(day: date, material: str, category: str) -> float:
    boost = 0.0
    ws = week_start(day)
    for name, dates in FESTIVALS.items():
        for f in dates:
            n = (week_start(f) - ws).days // 7
            if 0 <= n <= 3:
                # Peak 1-2 weeks before the festival.
                shape = {0: 0.6, 1: 1.0, 2: 0.9, 3: 0.5}[n]
                boost += FESTIVAL_WEIGHT[name] * shape
    scale = FESTIVE.get(material, 0.4) * (1.4 if category in ETHNIC_CATEGORIES else 1.0)
    return 1 + boost * scale


def _season_factor(day: date, material: str, category: str) -> float:
    f = 1.0
    if in_wedding_season(day) and (material == "SILK" or category in ("Saree Materials", "Embroidered Fabrics")):
        f *= 1.35
    s = season(day)
    if s == "summer":
        f *= {"COTTON": 1.3, "LINEN": 1.4, "WOOL": 0.35}.get(material, 1.0)
    elif s == "winter":
        f *= {"WOOL": 1.9, "LINEN": 0.75}.get(material, 1.0) * (1.25 if category == "Home Furnishing" else 1.0)
    return f


DOW = np.array([0.85, 0.9, 0.95, 1.0, 1.05, 1.3, 1.25])


def simulate(p: Profile, end: date, days: int, rng: np.random.Generator) -> list[DailyRow]:
    """Daily rows for each active variant of `p`, for the `days` days before `end` (exclusive)."""
    if not p.variants:
        return []
    start = end - timedelta(days=days)
    unit_floor = 2.0 if p.unit == "METRE" else 1.0
    cover = rng.uniform(30, 60) if rng.random() < 0.15 else rng.uniform(5, 26)
    base_week = max(unit_floor, (p.stock or 40.0) / cover)
    trend = rng.normal(0.0, 0.18)  # per year, log scale
    infl = INFLATION.get(p.material, 0.03)
    # Promotions: (start day index, length, discount)
    promos = []
    for _ in range(int(rng.integers(3, 6)) * max(1, days // 365)):
        promos.append((int(rng.integers(0, days)), int(rng.integers(7, 15)), float(rng.uniform(0.10, 0.25))))
    weights = rng.dirichlet(np.ones(len(p.variants)) * 2.0)
    level = 0.0
    stock = (p.stock or base_week * 6) * rng.uniform(1.0, 2.0)
    pending: list[tuple[int, float]] = []  # (arrival day index, qty)
    out: list[DailyRow] = []
    for i in range(days):
        day = start + timedelta(days=i)
        years_back = (end - day).days / 365.0
        list_price = p.price * (1 + infl) ** (-years_back)
        disc = next((d for s, n, d in promos if s <= i < s + n), 0.0)
        price = round(list_price * (1 - disc), 2)
        level += rng.normal(0, 0.012)
        mean = (base_week / 7) * DOW[day.weekday()] * _festival_boost(day, p.material, p.category) * _season_factor(day, p.material, p.category)
        mean *= math.exp(trend * (-years_back) + level) * (1 - disc) ** -1.5
        # Orders: Gamma-Poisson count, lumpy sizes.
        avg_size = 2.8 if p.unit == "METRE" else 1.2
        n_orders = rng.poisson(rng.gamma(2.0, mean / avg_size / 2.0)) if mean > 0 else 0
        if p.unit == "METRE":
            sizes = rng.choice([1, 1.5, 2, 2.5, 3, 4, 5, 6], size=n_orders, p=[0.08, 0.1, 0.2, 0.17, 0.17, 0.13, 0.09, 0.06])
            bulk = rng.random(n_orders) < 0.03
            sizes = np.where(bulk, rng.integers(20, 61, n_orders), sizes)
        else:
            sizes = rng.choice([1, 2, 3], size=n_orders, p=[0.8, 0.15, 0.05])
        demand = float(np.sum(sizes))
        # Restocking: arrivals, then reorder when cover drops below ~2 weeks.
        for arr in [a for a in pending if a[0] == i]:
            stock += arr[1]
        pending = [a for a in pending if a[0] != i]
        sold = min(demand, stock)
        stock -= sold
        if stock < base_week * 2 and not pending:
            pending.append((i + int(rng.integers(7, 22)), base_week * rng.uniform(6, 10)))
        for vid, w in zip(p.variants, weights, strict=True):
            q = round(sold * w * 2) / 2 if p.unit == "METRE" else float(round(sold * w))
            out.append(DailyRow(vid, day, q, round(q * price, 2), price, round(stock * w, 2)))
    return out


def write(conn, rows: list[DailyRow]) -> int:
    buf = io.StringIO()
    for r in rows:
        buf.write(f"{r.variant_id}\t{r.day.isoformat()}\tSYNTHETIC\t{r.qty}\t{r.revenue}\t{r.price}\t{r.stock}\n")
    buf.seek(0)
    with conn.cursor() as cur:
        with cur.copy("COPY sales_daily (variant_id, sale_date, source, quantity_sold, revenue, avg_unit_price, stock_on_hand) FROM STDIN") as cp:
            cp.write(buf.read())
    return len(rows)


def generate(pool, days: int = 730, seed: int = 2026, reset_only: bool = False) -> dict:
    """Replace the SYNTHETIC rows (never touches real ones). Used by the CLI and the dev-only API route."""
    from .data import profiles  # noqa: PLC0415

    end = datetime.now(ZoneInfo("Asia/Kolkata")).date()
    with pool.connection() as conn, conn.transaction():
        deleted = conn.execute("DELETE FROM sales_daily WHERE source = 'SYNTHETIC'").rowcount
        if reset_only:
            return {"deleted": deleted, "rows": 0, "products": 0}
        rng = np.random.default_rng(seed)
        n = 0
        profs = profiles(conn)
        for p in profs:
            n += write(conn, simulate(p, end, days, rng))
    return {"deleted": deleted, "rows": n, "products": len(profs), "days": days, "until": (end - timedelta(days=1)).isoformat()}


def main() -> None:
    from psycopg_pool import ConnectionPool  # noqa: PLC0415

    from core.config import Settings  # noqa: PLC0415

    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--days", type=int, default=730)
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--reset", action="store_true", help="only delete synthetic rows")
    args = ap.parse_args()
    s = Settings()
    if s.node_env == "production":
        raise SystemExit("Refusing to write synthetic sales history in production.")
    if not s.database_url:
        raise SystemExit("DATABASE_URL is not set.")
    with ConnectionPool(s.database_url, min_size=1, max_size=1, kwargs={"client_encoding": "utf8"}) as pool:
        out = generate(pool, args.days, args.seed, args.reset)
    if args.reset:
        print(f"Deleted {out['deleted']} synthetic sales rows.")
        return
    print(f"Wrote {out['rows']} SYNTHETIC daily rows for {out['products']} products ({args.days} days up to {out['until']}). "
          "Real order history is untouched. Run a forecast: Admin > Forecasting > Run now, or wait for the AI service's daily run.")


if __name__ == "__main__":
    main()
