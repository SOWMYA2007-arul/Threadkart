"""Forecasting: calendar, simulator, features without leakage, backtest rules, intervals, price index, insights."""

from datetime import date, timedelta

import numpy as np
import pytest

from forecasting import backtest as bt
from forecasting import models, price
from forecasting.calendar import features, reason, weeks_until
from forecasting.data import Profile, Series
from forecasting.intervals import calibrate, sample
from forecasting.job import NotEnoughHistory, choose_source, summarise
from forecasting.synth import simulate

MON = date(2026, 1, 5)


def profile(i=0, material="COTTON", unit="METRE", stock=100.0, seller="s1", price_=300.0, category="Cotton") -> Profile:
    return Profile(f"p{i}", seller, material, category, unit, date(2024, 1, 1), price_, stock, [f"p{i}a", f"p{i}b"])


def series(q, p: Profile | None = None, start=MON, prices=None) -> Series:
    q = np.asarray(q, dtype=float)
    weeks = [start + timedelta(weeks=k) for k in range(len(q))]
    pr = np.asarray(prices, dtype=float) if prices is not None else np.where(q > 0, 300.0, np.nan)
    return Series(p or profile(), weeks, q, pr, np.zeros(len(q)))


# ------------------------------------------------------------------ calendar
def test_calendar_festival_lead_and_reason():
    diwali_week = date(2026, 11, 2)  # Diwali 8 Nov 2026 (Sunday) -> week of Mon 2 Nov
    assert weeks_until("diwali", diwali_week) == 0
    assert weeks_until("diwali", diwali_week - timedelta(weeks=2)) == 2
    assert features(diwali_week - timedelta(weeks=1))["diwali_window"] == 1.0
    assert features(date(2026, 7, 6))["diwali_lead"] == 9.0
    assert reason(date(2026, 10, 19)) == "Diwali shopping"
    assert reason(date(2026, 12, 7)) == "Wedding season"
    assert reason(date(2026, 7, 6)) is None


# ------------------------------------------------------------------ simulator
def test_simulator_is_labelled_censored_and_reproducible():
    p = profile(stock=60.0)
    a = simulate(p, date(2026, 11, 16), 200, np.random.default_rng(1))
    b = simulate(p, date(2026, 11, 16), 200, np.random.default_rng(1))
    assert [r.qty for r in a] == [r.qty for r in b]
    assert {r.variant_id for r in a} == set(p.variants)
    assert all(r.qty >= 0 and r.stock >= 0 and r.price > 0 for r in a)
    assert all(r.qty * 2 == int(r.qty * 2) for r in a)  # metres sold in 0.5 m steps
    assert max(r.day for r in a) == date(2026, 11, 15)


def test_simulator_plants_festival_lift_for_silk():
    p = profile(material="SILK", category="Saree Materials", stock=400.0)
    rows = simulate(p, date(2026, 12, 28), 730, np.random.default_rng(3))
    def total(a, b):
        return sum(r.qty for r in rows if a <= r.day < b)
    run_up = total(date(2026, 10, 12), date(2026, 11, 9))  # 4 weeks before Diwali 2026
    july = total(date(2026, 6, 29), date(2026, 7, 27))
    assert run_up > 1.5 * july


# ------------------------------------------------------------------ features and leakage
def test_rows_never_use_the_target_week():
    q = np.arange(1, 31, dtype=float)
    s = series(q)
    r = models.build_rows([s], horizon=3, origins=[(0, 20)])
    names = r.names
    assert r.y.tolist() == [q[21], q[22], q[23]]
    lag0 = r.X[:, names.index("lag0")] * r.scale
    assert np.allclose(lag0, q[20])  # latest feature is the origin week itself
    assert r.target_week == [s.weeks[21], s.weeks[22], s.weeks[23]]


def test_backtest_trains_only_on_the_past():
    seen = []

    class Spy(models.Model):
        name, label = "spy", "spy"

        def fit(self, rows):
            seen.append(max(rows.target_week))
            return self

        def predict(self, rows, series):
            return np.ones(len(rows.y))

    s = [series(np.random.default_rng(i).poisson(5, 80)) for i in range(3)]
    res = bt.run(s, horizon=4, n_origins=3, step=4, models=[models.MovingAverage, Spy])
    assert sorted(seen) == res.origins  # trained up to exactly each origin, never later


def test_baselines():
    s = series(list(range(1, 61)))
    r = models.build_rows([s], horizon=2, origins=[(0, 54)])
    assert models.Naive().predict(r, [s]).tolist() == [55.0, 55.0]
    assert models.MovingAverage().predict(r, [s]).tolist() == [np.mean(range(48, 56))] * 2
    assert models.SeasonalNaive().predict(r, [s]).tolist() == [4.0, 5.0]  # same weeks one year earlier


def test_learned_model_needs_a_margin_to_be_selected():
    rng = np.random.default_rng(0)
    s = [series(rng.poisson(8, 70).astype(float), profile(i)) for i in range(6)]

    class SlightlyBetter(models.Model):
        """Copies the moving average with tiny improvements: not enough to replace it."""

        name, label = "ridge", "slightly better"

        def predict(self, rows, series):
            return models.MovingAverage().predict(rows, series) * 0.999

    res = bt.run(s, horizon=4, n_origins=2, models=[models.Naive, models.MovingAverage, SlightlyBetter])
    assert res.selected == "moving_average"


def test_xgboost_learns_a_planted_festival_effect():
    rng = np.random.default_rng(5)
    start = date(2024, 12, 30)  # 100 weeks: trains on Diwali 2025, tested on the run-up to Diwali 2026
    ss = []
    for i in range(12):
        q = []
        for k in range(100):
            w = start + timedelta(weeks=k)
            lift = 2.5 if features(w)["diwali_window"] else 1.0
            q.append(rng.poisson(20 * lift))
        ss.append(series(q, profile(i), start=start))
    res = bt.run(ss, horizon=4, n_origins=6, step=4, models=[models.MovingAverage, models.XGBoost])
    ev = res.eval_rows
    fest = np.array([features(w)["diwali_window"] == 1.0 for w in ev.target_week])
    assert fest.any()
    bias = {n: (p[fest] - ev.y[fest]).sum() / ev.y[fest].sum() for n, p in res.preds.items()}
    assert bias["moving_average"] < -0.25 and abs(bias["xgboost"]) < 0.15


# ------------------------------------------------------------------ intervals and insights
def test_sampling_shapes_and_calibration_on_known_noise():
    rng = np.random.default_rng(2)
    mu = rng.uniform(2, 30, size=(400, 8))
    y = rng.poisson(rng.gamma(1 / 0.3, mu * 0.3)).astype(float)  # true dispersion 0.3, no level error
    s = sample(mu[:3], 0.3, 0.0, n=50)
    assert s.shape == (3, 50, 8) and (s >= 0).all()
    cal = calibrate(mu, y, np.repeat(np.arange(4), 100))
    assert 0.7 <= cal.weekly_coverage <= 0.9
    assert cal.alpha in (0.25, 0.5)


def test_summary_stockout_risk():
    weeks = [MON + timedelta(weeks=k) for k in range(4)]
    sims = np.full((1000, 4), 10.0)
    hist = np.full(60, 9.0)
    hist_w = [MON - timedelta(weeks=60 - k) for k in range(60)]
    low = summarise(sims, weeks, stock=25, qty_hist=hist, weeks_hist=hist_w, horizon=4)
    assert low["stockout_prob"] == 1.0 and low["stockout_week"] == weeks[2]  # 10+10+10 > 25 in week 3
    assert low["expected"] == 40 and low["last_period"] == 36
    assert set(low["seasonality"]) <= {str(m) for m in range(1, 13)}
    high = summarise(sims, weeks, stock=1000, qty_hist=hist, weeks_hist=hist_w, horizon=4)
    assert high["stockout_prob"] == 0.0 and high["stockout_week"] is None


def test_choose_source():
    stats = {"ORDERS": {"weeks": 30, "products": 25}, "SYNTHETIC": {"weeks": 104, "products": 160}}
    assert choose_source(stats, "auto", 26) == "ORDERS"
    assert choose_source({**stats, "ORDERS": {"weeks": 5, "products": 3}}, "auto", 26) == "SYNTHETIC"
    assert choose_source(stats, "synthetic", 26) == "SYNTHETIC"
    with pytest.raises(NotEnoughHistory):
        choose_source({"ORDERS": {"weeks": 5, "products": 3}}, "auto", 26)


# ------------------------------------------------------------------ price index
def test_price_index_recovers_inflation_despite_mix_changes():
    rng = np.random.default_rng(4)
    ss = []
    for i in range(12):
        base = 200 + 60 * i  # expensive and cheap listings
        pr = base * (1.06 ** (np.arange(60) / 52))
        q = rng.poisson(3, 60).astype(float)
        if i >= 8:
            q[:30] = 0  # expensive listings only start selling halfway: a plain median would jump up
        ss.append(series(q, profile(i, seller=f"s{i % 4}", price_=float(pr[-1])), prices=np.where(q > 0, pr, np.nan)))
    idx = price.weekly_index(ss)
    t = price.trend(idx["COTTON"], 8, ss[0].weeks[-1])
    assert 4.0 <= t["changePerYearPct"] <= 8.0
    assert len(t["projection"]) == 8 and all(p["lower"] <= p["median"] <= p["upper"] for p in t["projection"])


def test_price_index_needs_three_sellers():
    ss = [series(np.ones(30), profile(i, seller="s1" if i < 2 else "s2")) for i in range(4)]
    assert price.weekly_index(ss) == {}
