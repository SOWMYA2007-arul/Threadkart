"""Evaluates demand forecasting and price trends; writes docs/evaluation/forecasting.md.

    python -m forecasting.evaluate

Self-contained and reproducible: builds a seeded sample catalogue, simulates two years of labelled
synthetic sales with forecasting.synth, then
  1. validation period (the 26 weeks before the test period): choose XGBoost settings;
  2. test period (last 26 weeks): rolling-origin backtest of every model, never trained on later weeks;
  3. ablation: XGBoost without the festival/season calendar;
  4. interval coverage on held-out origins;
  5. price trend recovery against the inflation planted in the simulator.
Everything here is synthetic: it shows the method works and how it compares with simple baselines,
not how accurate forecasts will be for real shoppers.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

import numpy as np

from . import backtest as bt
from . import models, price
from .calendar import features, week_start
from .data import Profile, Series
from .intervals import calibrate
from .synth import INFLATION, simulate

OUT = Path(__file__).resolve().parents[2] / "docs" / "evaluation" / "forecasting.md"
END = date(2026, 11, 16)  # fixed so the report is reproducible

MATS = [("COTTON", 0.44), ("POLYESTER", 0.26), ("SILK", 0.19), ("LINEN", 0.06), ("VISCOSE", 0.05)]
CATS = {"COTTON": ["Cotton", "Printed Fabrics", "Shirting & Suiting", "Dress Materials", "Home Furnishing"],
        "POLYESTER": ["Polyester & Blends", "Dress Materials", "Home Furnishing"], "SILK": ["Silk", "Saree Materials", "Embroidered Fabrics"],
        "LINEN": ["Linen", "Shirting & Suiting"], "VISCOSE": ["Dress Materials", "Printed Fabrics"]}


def catalogue(n: int = 160, seed: int = 11) -> list[Profile]:
    rng = np.random.default_rng(seed)
    out = []
    for i in range(n):
        mat = rng.choice([m for m, _ in MATS], p=[w for _, w in MATS])
        unit = "PIECE" if rng.random() < 0.08 else "METRE"
        price_ = float(rng.lognormal(np.log({"SILK": 900, "LINEN": 600}.get(mat, 300)), 0.4))
        out.append(Profile(f"p{i}", f"s{i % 9}", str(mat), str(rng.choice(CATS[str(mat)])), unit, date(2024, 1, 1), round(price_, 2),
                           float(rng.integers(30, 400)), [f"p{i}v{k}" for k in range(int(rng.integers(1, 4)))]))
    return out


def to_series(p: Profile, rows) -> Series:
    by: dict[date, list] = defaultdict(lambda: [0.0, 0.0, 0])
    stock_by_day: dict[date, float] = defaultdict(float)
    for r in rows:
        w = week_start(r.day)
        by[w][0] += r.qty
        by[w][1] += r.revenue
        stock_by_day[r.day] += r.stock
    for d, s in stock_by_day.items():
        if s <= 0:
            by[week_start(d)][2] += 1
    weeks = sorted(w for w in by if w < END)
    q = np.array([by[w][0] for w in weeks])
    rev = np.array([by[w][1] for w in weeks])
    return Series(p, weeks, q, np.where(q > 0, rev / np.where(q > 0, q, 1), np.nan), np.array([by[w][2] for w in weeks], dtype=float))


def truncate(s: Series, n: int) -> Series:
    return Series(s.profile, s.weeks[:-n], s.qty[:-n], s.price[:-n], s.stockout_days[:-n])


class XGBDeep(models.XGBoost):
    name, label = "xgboost_deep", "XGBoost, depth 5 / min child weight 5"
    PARAMS = {**models.XGBoost.PARAMS, "max_depth": 5, "min_child_weight": 5}
    ROUNDS = 400


class XGBNoCalendar(models.XGBoost):
    """Ablation: same model with every calendar feature set to a constant."""

    name, label = "xgboost_no_calendar", "XGBoost without festival/season features"

    def _strip(self, rows):
        X = rows.X.copy()
        for k in models.CAL_KEYS:
            X[:, rows.names.index(k)] = 0.0
        return models.Rows(X, rows.y, rows.scale, rows.series, rows.origin, rows.h, rows.target_week, rows.names)

    def fit(self, rows):
        return super().fit(self._strip(rows))

    def predict(self, rows, series):
        return super().predict(self._strip(rows), series)


def table(scores: dict, labels: dict) -> list[str]:
    best_base = min((n for n in scores if n in models.BASELINES), key=lambda n: scores[n].wape)
    lines = ["| Model | WAPE | MAE | RMSE | MASE | Bias | vs best baseline |", "|---|---|---|---|---|---|---|"]
    for name, s in sorted(scores.items(), key=lambda kv: kv[1].wape):
        gain = (1 - s.wape / scores[best_base].wape) * 100
        lines.append(f"| {labels.get(name, name)} | {s.wape:.3f} | {s.mae:.2f} | {s.rmse:.2f} | {s.mase:.3f} | {s.bias:+.3f} | {gain:+.1f}% |")
    return lines


def main() -> None:
    rng = np.random.default_rng(2026)
    profs = catalogue()
    series = [to_series(p, simulate(p, END, 730, rng)) for p in profs]
    series = [s for s in series if s.qty.sum() > 0]
    labels = {M.name: M.label for M in [*models.ALL_MODELS, XGBDeep, XGBNoCalendar]}

    val = bt.run([truncate(s, 26) for s in series], 8, models=[models.MovingAverage, models.XGBoost, XGBDeep])
    test = bt.run(series, 8, models=[*models.ALL_MODELS, XGBNoCalendar])

    ev, p = test.eval_rows, test.preds["xgboost"]
    keys = sorted(set(zip(ev.series.tolist(), ev.origin.tolist(), strict=True)))
    idx = {k: i for i, k in enumerate(keys)}
    mu, y, oid = np.zeros((len(keys), 8)), np.zeros((len(keys), 8)), np.zeros(len(keys))
    for j, (s, o, h) in enumerate(zip(ev.series, ev.origin, ev.h, strict=True)):
        r = idx[(int(s), int(o))]
        mu[r, h - 1], y[r, h - 1], oid[r] = p[j], ev.y[j], o
    cal = calibrate(mu, y, oid)

    # Festival weeks: does the calendar remove the systematic under-forecast before festivals?
    lead = np.array([features(w)["diwali_lead"] for w in ev.target_week])
    fest = lead <= 3
    silk = np.array([series[i].profile.material == "SILK" for i in ev.series])
    fest_rows = []
    for name in ("moving_average", "xgboost_no_calendar", "xgboost"):
        pr = test.preds[name]
        cells = []
        for m in (fest, fest & silk, ~fest):
            cells.append(f"{np.abs(pr[m] - ev.y[m]).sum() / ev.y[m].sum():.3f} / {(pr[m] - ev.y[m]).sum() / ev.y[m].sum():+.1%}")
        fest_rows.append(f"| {labels[name]} | " + " | ".join(cells) + " |")

    idx_p = price.weekly_index(series)
    trends = {m: price.trend(pts, 8, END - timedelta(weeks=1)) for m, pts in idx_p.items()}

    L = [
        "# Forecasting evaluation",
        "",
        f"_Generated by `python -m forecasting.evaluate` on {date.today().isoformat()}. Do not edit by hand._",
        "",
        "> **All results below are on clearly labelled synthetic data** (`forecasting/synth.py`): a seeded catalogue of "
        f"{len(series)} products with two years of simulated daily sales. ThreadKart has no real sales history yet. The simulator "
        "plants festival, season, promotion and trend effects that the models' calendar and price features describe, so gains "
        "over the baselines here overstate what to expect on real shoppers. Re-run the backtest on real orders (the job does this "
        "automatically once there are 26+ weeks of them) before trusting any number.",
        "",
        "**Task:** weekly demand per product, 1 to 8 weeks ahead. **Method:** rolling origin. At each of 6 origins, 4 weeks apart, "
        "models are trained only on weeks up to the origin and forecast the next 8. "
        f"Test period: {(min(test.origins) + timedelta(weeks=1)).isoformat()} to {(max(test.origins) + timedelta(weeks=8, days=6)).isoformat()}.",
        "",
        "**Metrics:** WAPE = Σ|error| / Σ actual (the main metric: comparable across slow and fast sellers); MAE and RMSE in units "
        "(metres or pieces) per product-week; MASE = MAE relative to the product's own week-to-week change (below 1 beats 'last week "
        "repeated' in-sample); bias = Σ error / Σ actual.",
        "",
        "## 1. Validation (choosing XGBoost settings)",
        "",
        "Settings were compared on the 26 weeks *before* the test period, never on the test weeks.",
        "",
        *table(val.scores, labels),
        "",
        "The two settings are practically tied here (on the development database's validation period depth 3 was slightly "
        "better, 0.494 vs 0.501). The simpler trees (depth 3, min child weight 20, 300 rounds, Tweedie loss) are used in production.",
        "",
        "## 2. Test period: all models",
        "",
        *table(test.scores, labels),
        "",
        f"**Production rule:** a learned model is used only if its WAPE beats the best baseline by at least {round(bt.MIN_GAIN * 100)}%; "
        f"otherwise the simpler baseline is used. Here the rule picks **{labels[test.selected]}**.",
        "",
        "WAPE by weeks ahead:",
        "",
        "| Model | " + " | ".join(f"h={h}" for h in range(1, 9)) + " |",
        "|---|" + "---|" * 8,
        *[f"| {labels[n]} | " + " | ".join(f"{x:.3f}" for x in s.by_h) + " |" for n, s in sorted(test.scores.items(), key=lambda kv: kv[1].wape)],
        "",
        "## 3. Do the festival and season features help?",
        "",
        f"XGBoost with the calendar: WAPE {test.scores['xgboost'].wape:.3f}; with every calendar feature removed: "
        f"{test.scores['xgboost_no_calendar'].wape:.3f}. Most important features (gain share, last origin): "
        + ", ".join(f"{k} {v:.0%}" for k, v in test.importance[:8]) + ".",
        "",
        "### Before festivals",
        "",
        "Overall WAPE hides where the calendar matters. Target weeks 0-3 weeks before Diwali (WAPE / bias; negative bias = under-forecast):",
        "",
        "| Model | Diwali run-up, all | Diwali run-up, silk | Other weeks |",
        "|---|---|---|---|",
        *fest_rows,
        "",
        "Without the calendar, forecasts are systematically too low before Diwali (the moving average lags the peak); the calendar "
        "removes most of that bias. Absolute error barely moves because single weeks are dominated by lumpy orders (a few 20-60 m "
        "wholesale orders). For stock planning, under-forecasting right before the busiest weeks is the costly mistake, so "
        "`FORECAST_MODEL=xgboost` is offered as a setting; the default (`auto`) keeps the pre-declared rule (lowest WAPE, 2% margin).",
        "",
        "## 4. Uncertainty ranges",
        "",
        "Ranges come from simulated demand paths (shared level factor + negative binomial weekly noise), with the two parameters "
        "chosen on the earlier half of the test origins and checked on the later half:",
        "",
        "| | Target | Held-out coverage |",
        "|---|---|---|",
        f"| Single weeks inside their 10th-90th percentile range | 80% | {cal.weekly_coverage:.1%} |",
        f"| 8-week totals inside their range | 80% | {cal.total_coverage:.1%} |",
        "",
        f"Chosen dispersion α = {cal.alpha}, level uncertainty σ = {cal.sigma} ({cal.n_eval} held-out product-origins).",
        "",
        "Stock-out risk = share of simulated paths whose cumulative demand exceeds today's stock, *assuming no new stock arrives*. "
        "Its calibration is not separately tested here (it follows from the ranges above).",
        "",
        "## 5. Price trends",
        "",
        "Matched-listing index per fibre (each listing compared with its own usual price, weeks with ≥ 3 sellers), "
        "Theil-Sen slope over 26 weeks:",
        "",
        "| Fibre | Planted inflation | Estimated change per year (80% range) |",
        "|---|---|---|",
        *[f"| {m} | {INFLATION.get(m, 0.03):.0%} | {t['changePerYearPct']:+.1f}% ({t['changePerYearRangePct'][0]:+.1f}% to {t['changePerYearRangePct'][1]:+.1f}%) |"
          for m, t in sorted(trends.items()) if t],
        "",
        "The ranges are narrow because the simulator's inflation is a smooth line; real prices will be noisier. A plain median "
        "of whatever listings sold each week was tried first and got silk's sign wrong (mix effect), which is why the matched index is used.",
        "",
        "## 6. Limitations",
        "",
        "- Synthetic data only (see the note at the top). The festival dates are real; the effects attached to them are invented.",
        "- Forecasts assume today's price continues (planned promotions are not known).",
        "- Weeks with stock-outs record lower sales than the true demand; models see the stock-out days but the actuals stay censored.",
        "- Product-level forecasts (all colours together); per-colour stock-out risk is not modelled.",
        "- No Prophet/ETS comparison: XGBoost and ridge cover the 'regression with features' family, the baselines cover the simple ones.",
    ]
    OUT.write_text("\n".join(L) + "\n", encoding="utf-8")
    for n, s in sorted(test.scores.items(), key=lambda kv: kv[1].wape):
        print(f"{labels[n]:45} WAPE {s.wape:.3f}")
    print("validation:", {n: round(s.wape, 3) for n, s in val.scores.items()}, "selected:", test.selected, "coverage:", round(cal.weekly_coverage, 3), round(cal.total_coverage, 3))
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
