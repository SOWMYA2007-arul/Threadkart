"""The forecasting job: history -> backtest -> model choice -> calibrated forecasts -> seller insight numbers.

Runs daily inside the AI service (FORECAST_INTERVAL_HOURS) and on demand (admin "Run now").
Each successful run writes:
  * a DEMAND forecast_run with the backtest table for every model, the chosen model, interval
    calibration and feature importance; forecast_results per product and week (median, 10th-90th
    percentile, cumulative stock-out risk); forecast_product_summaries (horizon totals, stock-out
    probability, peak week and its reason, monthly seasonality);
  * a PRICE forecast_run with the weekly market price index per fibre and its trend projection.

Data: real order history when there is enough of it (FORECAST_MIN_REAL_WEEKS weeks across 10+
products), otherwise the clearly labelled synthetic history, never both. FORECAST_DATA forces one.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import defaultdict
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import numpy as np
from psycopg.types.json import Jsonb

from . import backtest as bt
from . import data, price
from .calendar import reason
from .intervals import calibrate, sample
from .models import ALL_MODELS, BASELINES, build_rows

log = logging.getLogger("ai.forecast")
VERSION = "p9.1"


class NotEnoughHistory(Exception):
    pass


def choose_source(stats: dict[str, dict], mode: str, min_real_weeks: int) -> str:
    real = stats.get("ORDERS", {})
    if mode == "orders" or (mode == "auto" and real.get("weeks", 0) >= min_real_weeks and real.get("products", 0) >= 10):
        if not real:
            raise NotEnoughHistory("No paid orders yet.")
        return "ORDERS"
    if mode in ("synthetic", "auto") and stats.get("SYNTHETIC"):
        return "SYNTHETIC"
    raise NotEnoughHistory(
        f"Not enough sales history: real orders cover {real.get('weeks', 0)} weeks (need {min_real_weeks}). "
        "For development, generate labelled synthetic history with `python -m forecasting.synth`."
    )


def summarise(samples: np.ndarray, mu_weeks: list[date], stock: float, qty_hist: np.ndarray, weeks_hist: list[date], horizon: int) -> dict:
    """samples: (n, H) simulated demand for one product."""
    tot = samples.sum(axis=1)
    cum = np.cumsum(samples, axis=1)
    risk = (cum > stock).mean(axis=0)
    med = np.median(samples, axis=0)
    first = next((w for w, r in zip(mu_weeks, risk, strict=True) if r >= 0.5), None)
    peak_i = int(np.argmax(samples.mean(axis=0)))
    seasonality = {}
    if len(qty_hist) >= 52:
        by_m: dict[int, list[float]] = defaultdict(list)
        for w, q in zip(weeks_hist[-104:], qty_hist[-104:], strict=True):
            by_m[w.month].append(q)
        overall = float(np.mean(qty_hist[-104:])) or 1.0
        seasonality = {str(m): round(float(np.mean(v)) / overall, 2) for m, v in sorted(by_m.items())}
    return {
        "expected": float(np.median(tot)), "lower": float(np.percentile(tot, 10)), "upper": float(np.percentile(tot, 90)),
        "stockout_prob": float((tot > stock).mean()), "stockout_week": first, "risk": risk, "median": med,
        "lo": np.percentile(samples, 10, axis=0), "hi": np.percentile(samples, 90, axis=0),
        "peak_week": mu_weeks[peak_i], "peak_reason": reason(mu_weeks[peak_i]),
        "last_period": float(qty_hist[-horizon:].sum()), "seasonality": seasonality,
    }


class ForecastJob:
    def __init__(self, pool, horizon: int = 8, mode: str = "auto", min_real_weeks: int = 26, clock=None, model: str = "auto"):
        self.pool = pool
        self.model = model
        self.horizon = horizon
        self.mode = mode
        self.min_real_weeks = min_real_weeks
        self.clock = clock or (lambda: datetime.now(ZoneInfo("Asia/Kolkata")))
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.last: dict | None = None

    def start(self, interval_hours: float, first_delay_s: float = 60.0) -> None:
        if interval_hours <= 0 or self._thread:
            return

        def loop():
            if self._stop.wait(first_delay_s):
                return
            while not self._stop.is_set():
                try:
                    self.run()
                except Exception:  # logged in run()
                    pass
                self._stop.wait(interval_hours * 3600)

        self._thread = threading.Thread(target=loop, name="forecast-job", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def run(self, wait_s: float = 300.0) -> dict:
        if not self._lock.acquire(blocking=False):
            if not self._lock.acquire(timeout=wait_s):
                return {"status": "BUSY"}
            self._lock.release()
            return {**(self.last or {}), "joined": True}
        t0 = time.monotonic()
        try:
            out = self._run()
            out["seconds"] = round(time.monotonic() - t0, 1)
            self.last = {"status": "SUCCEEDED", **out}
            log.info("forecast run: %s", self.last)
            return self.last
        except NotEnoughHistory as err:
            self.last = {"status": "SKIPPED", "reason": str(err)}
            log.info("forecast skipped: %s", err)
            return self.last
        except Exception as err:
            log.exception("forecast run failed")
            self.last = {"status": "FAILED", "error": str(err)[:300]}
            raise
        finally:
            self._lock.release()

    # ------------------------------------------------------------------ the run
    def _run(self) -> dict:
        end_week = data.current_week(self.clock().date())
        H = self.horizon
        with self.pool.connection() as conn:
            with conn.transaction():
                refreshed = data.refresh_orders(conn)
            stats = data.history_stats(conn)
            source = choose_source(stats, self.mode, self.min_real_weeks)
            profs = data.profiles(conn)
            series = [s for s in data.weekly_series(conn, source, profs, end_week) if s.qty.sum() > 0]
        if not series:
            raise NotEnoughHistory("No product has sales in the chosen history.")
        weeks_of_history = max(len(s.weeks) for s in series)
        n_origins = max(1, min(6, (weeks_of_history - 16 - H) // 4))
        result = bt.run(series, H, n_origins=n_origins)
        if self.model != "auto":
            result.selected = self.model  # FORECAST_MODEL override (the backtest table still shows every model)
        model_cls = next(M for M in ALL_MODELS if M.name == result.selected)

        # Interval calibration on the chosen model's backtest forecasts.
        mu_bt, y_bt, oid = self._paths_input(result)
        cal = calibrate(mu_bt, y_bt, oid)

        # Final model on all history, forecasts from the last complete week.
        all_rows = build_rows(series, H)
        model = model_cls().fit(all_rows) if result.selected not in BASELINES else model_cls()
        pairs = [(i, len(s.qty) - 1) for i, s in enumerate(series)]
        fut = build_rows(series, H, origins=pairs)
        mu = np.maximum(model.predict(fut, series), 0.0).reshape(len(series), H)
        sims = sample(mu, cal.alpha, cal.sigma, n=2000, seed=42)
        weeks = [end_week + timedelta(weeks=k) for k in range(H)]  # forecast weeks: this week .. H-1 weeks ahead

        uses_synth = source == "SYNTHETIC"
        # The final model trains on all history (train_start..train_end); the rolling backtest period is in
        # metrics.backtest (test_start/test_end stay empty: they describe a single hold-out split).
        metrics = {
            "backtest": {"from": (min(result.origins) + timedelta(weeks=1)).isoformat(), "to": (max(result.origins) + timedelta(weeks=H, days=6)).isoformat()},
            "source": source,
            "historyWeeks": weeks_of_history,
            "products": len(series),
            "origins": [o.isoformat() for o in result.origins],
            "models": {name: {"label": next(M.label for M in ALL_MODELS if M.name == name), **s.as_dict()} for name, s in result.scores.items()},
            "selected": result.selected,
            "selectedBy": "setting FORECAST_MODEL" if self.model != "auto" else "lowest backtest WAPE (learned models need a 2% margin)",
            "minGainPct": round(bt.MIN_GAIN * 100),
            "intervals": cal.as_dict(),
            "importance": [[k, round(v, 4)] for k, v in result.importance],
            "refreshedOrderRows": refreshed,
        }
        with self.pool.connection() as conn, conn.transaction():
            run_id = conn.execute(
                """INSERT INTO forecast_runs (target, model_name, model_version, params, train_start, train_end,
                                              horizon_days, metrics, uses_synthetic, status, finished_at)
                   VALUES ('DEMAND', %s, %s, %s, %s, %s, %s, %s, %s, 'SUCCEEDED', now()) RETURNING id""",
                (result.selected, VERSION, Jsonb({"horizonWeeks": H, "alpha": cal.alpha, "sigma": cal.sigma, "unit": "week", "xgboost": {"rounds": 300}}),
                 min(s.weeks[0] for s in series), end_week - timedelta(days=1), H * 7, Jsonb(metrics), uses_synth),
            ).fetchone()[0]
            res_rows, sum_rows = [], []
            for i, s in enumerate(series):
                sm = summarise(sims[i], weeks, s.profile.stock, s.qty, s.weeks, H)
                for k, w in enumerate(weeks):
                    lo, med, hi = float(sm["lo"][k]), float(sm["median"][k]), float(sm["hi"][k])
                    res_rows.append((run_id, s.profile.product_id, w, round(med, 2), round(min(lo, med), 2), round(max(hi, med), 2), round(float(sm["risk"][k]), 4)))
                lo_t, exp_t, hi_t = sorted((sm["lower"], sm["expected"], sm["upper"]))
                sum_rows.append((run_id, s.profile.product_id, H, len(s.weeks), round(sm["last_period"], 2), round(exp_t, 2), round(lo_t, 2), round(hi_t, 2),
                                 round(s.profile.stock, 2), round(sm["stockout_prob"], 4), sm["stockout_week"], sm["peak_week"], sm["peak_reason"], Jsonb(sm["seasonality"])))
            with conn.cursor() as cur:
                cur.executemany(
                    """INSERT INTO forecast_results (run_id, product_id, forecast_date, predicted, lower_bound, upper_bound, stockout_risk)
                       VALUES (%s, %s, %s, %s, %s, %s, %s)""", res_rows)
                cur.executemany(
                    """INSERT INTO forecast_product_summaries (run_id, product_id, horizon_weeks, history_weeks, last_period, expected, lower_bound, upper_bound,
                                                               stock_available, stockout_prob, stockout_week, peak_week, peak_reason, seasonality)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""", sum_rows)
            price_run = self._price(conn, series, end_week, uses_synth, source)
            self._prune(conn)
        return {"runId": str(run_id), "priceRunId": price_run, "source": source, "selected": result.selected, "products": len(series),
                "wape": {k: round(v.wape, 3) for k, v in result.scores.items()}, "coverage80": round(cal.weekly_coverage, 3)}

    def _paths_input(self, result: bt.BacktestResult):
        ev, p = result.eval_rows, result.preds[result.selected]
        keys = sorted(set(zip(ev.series.tolist(), ev.origin.tolist(), strict=True)))
        idx = {k: i for i, k in enumerate(keys)}
        mu = np.zeros((len(keys), result.horizon))
        y = np.zeros_like(mu)
        oid = np.zeros(len(keys))
        for j, (s, o, h) in enumerate(zip(ev.series, ev.origin, ev.h, strict=True)):
            r = idx[(int(s), int(o))]
            mu[r, h - 1], y[r, h - 1] = p[j], ev.y[j]
            oid[r] = ev.target_week[j].toordinal() - 7 * int(h)
        return mu, y, oid

    def _price(self, conn, series, end_week: date, uses_synth: bool, source: str) -> str | None:
        idx = price.weekly_index(series)
        if not idx:
            return None
        last = end_week - timedelta(weeks=1)
        trends = {m: price.trend(pts, self.horizon, last) for m, pts in idx.items()}
        metrics = {"source": source, "minSellers": price.MIN_SELLERS, "history": idx, "trend": trends}
        run_id = conn.execute(
            """INSERT INTO forecast_runs (target, model_name, model_version, params, train_start, train_end, horizon_days, metrics, uses_synthetic, status, finished_at)
               VALUES ('PRICE', 'theil_sen_trend', %s, %s, %s, %s, %s, %s, %s, 'SUCCEEDED', now()) RETURNING id""",
            (VERSION, Jsonb({"windowWeeks": 26}), min(s.weeks[0] for s in series), end_week - timedelta(days=1), self.horizon * 7, Jsonb(metrics), uses_synth),
        ).fetchone()[0]
        rows = [(run_id, f"price:{m}", p["week"], p["median"], p["lower"], p["upper"]) for m, t in trends.items() if t for p in t["projection"]]
        with conn.cursor() as cur:
            cur.executemany("INSERT INTO forecast_results (run_id, series_key, forecast_date, predicted, lower_bound, upper_bound) VALUES (%s, %s, %s, %s, %s, %s)", rows)
        return str(run_id)

    @staticmethod
    def _prune(conn) -> None:
        """Keep the last 10 runs per target; older forecasts are deleted with their results."""
        conn.execute(
            """DELETE FROM forecast_runs WHERE id IN (
                 SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY target ORDER BY started_at DESC) AS n FROM forecast_runs) r WHERE n > 10)"""
        )
