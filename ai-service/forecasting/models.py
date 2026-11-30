"""Weekly demand models: three baselines, ridge regression and a global XGBoost model.

All models answer the same question: standing at the end of week t (the "origin"), how much of this
product will sell in week t+h, for h = 1..H? Learned models are *global*: one model for all products,
trained on (product, origin, horizon) rows whose target week is no later than the origin they are used
from, so evaluation never sees the future.

Scale: each row is divided by the product's recent average (last 13 weeks, at least 0.5 unit/week),
so slow and fast sellers share one model; predictions are multiplied back.
"""

from __future__ import annotations

import warnings
from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np

from .calendar import features as cal_features
from .data import Series

MATERIALS = ["COTTON", "SILK", "LINEN", "POLYESTER", "VISCOSE", "WOOL", "BLEND"]
CATEGORIES = ["Cotton", "Silk", "Linen", "Polyester & Blends", "Dress Materials", "Saree Materials", "Shirting & Suiting", "Printed Fabrics", "Embroidered Fabrics", "Home Furnishing"]
CAL_KEYS = list(cal_features(date(2026, 1, 5)).keys())


@dataclass
class Rows:
    X: np.ndarray
    y: np.ndarray          # nan when the target week is in the future
    scale: np.ndarray
    series: np.ndarray     # index into the series list
    origin: np.ndarray     # index of the origin week within that series
    h: np.ndarray
    target_week: list      # date of the target week
    names: list[str]


def _lag(q: np.ndarray, t: int, k: int, scale: float) -> float:
    return q[t - k] / scale if t - k >= 0 else np.nan


def _win(q: np.ndarray, t: int, n: int, scale: float) -> np.ndarray:
    return q[max(0, t - n + 1) : t + 1] / scale


def feature_names() -> list[str]:
    return (
        ["h", "lag0", "lag1", "lag2", "lag3", "mean4", "mean8", "mean13", "std8", "max13", "ly", "ly3", "hist_weeks",
         "promo", "stockout0", "stockout4", "trend", "is_metre", "log_price", "price_rel"]
        + [f"mat_{m}" for m in MATERIALS] + [f"cat_{c}" for c in CATEGORIES] + CAL_KEYS
    )


def build_rows(series: list[Series], horizon: int, origins: list[tuple[int, int]] | None = None, min_history: int = 4) -> Rows:
    """Rows for every (series, origin, h). `origins`: explicit (series index, origin index) pairs; default:
    every origin with at least `min_history` weeks behind it and its target inside the history."""
    price_by_cat: dict[str, list[float]] = {}
    for s in series:
        price_by_cat.setdefault(s.profile.category, []).append(s.profile.price)
    cat_median = {c: float(np.median(v)) for c, v in price_by_cat.items()}
    feats, ys, scales, sids, oids, hs, tw = [], [], [], [], [], [], []
    pairs = origins if origins is not None else [(i, t) for i, s in enumerate(series) for t in range(min_history - 1, len(s.qty) - 1)]
    for i, t in pairs:
        s = series[i]
        q = s.qty
        recent = q[max(0, t - 12) : t + 1]
        scale = max(float(recent.mean()), 0.5)
        p_hist = s.price[max(0, t - 12) : t + 1]
        med_p = np.nanmedian(p_hist) if np.any(~np.isnan(p_hist)) else np.nan
        promo = (s.price[t] / med_p) if (not np.isnan(s.price[t]) and med_p and not np.isnan(med_p)) else 1.0
        m13 = _win(q, t, 13, scale)
        static = [1.0 if s.profile.unit == "METRE" else 0.0, float(np.log1p(s.profile.price)),
                  s.profile.price / cat_median.get(s.profile.category, s.profile.price or 1.0) if s.profile.price else 1.0]
        static += [1.0 if s.profile.material == m else 0.0 for m in MATERIALS]
        static += [1.0 if s.profile.category == c else 0.0 for c in CATEGORIES]
        for h in range(1, horizon + 1):
            j = t + h
            ly_i = j - 52
            ly = q[ly_i] / scale if 0 <= ly_i < len(q) else np.nan
            around = q[max(0, ly_i - 1) : max(0, ly_i + 2)]  # weeks around the same week last year
            ly3 = float(around.mean()) / scale if ly_i >= 1 and around.size else np.nan
            week = s.weeks[t] + timedelta(weeks=h)
            cf = cal_features(week)
            row = [h, _lag(q, t, 0, scale), _lag(q, t, 1, scale), _lag(q, t, 2, scale), _lag(q, t, 3, scale), float(_win(q, t, 4, scale).mean()), float(_win(q, t, 8, scale).mean()), float(m13.mean()), float(_win(q, t, 8, scale).std()),
                   float(m13.max()), ly, ly3, float(min(t + 1, 104)), promo, float(s.stockout_days[t]),
                   float(s.stockout_days[max(0, t - 3) : t + 1].sum()), float(_win(q, t, 4, scale).mean() - m13.mean())]
            feats.append(row + static + [cf[k] for k in CAL_KEYS])
            ys.append(q[j] if j < len(q) else np.nan)
            scales.append(scale)
            sids.append(i)
            oids.append(t)
            hs.append(h)
            tw.append(week)
    X = np.asarray(feats, dtype=np.float64) if feats else np.zeros((0, len(feature_names())))
    return Rows(X, np.asarray(ys, dtype=np.float64), np.asarray(scales), np.asarray(sids), np.asarray(oids), np.asarray(hs), tw, feature_names())


# ------------------------------------------------------------------ models
class Model:
    name: str
    label: str

    def fit(self, rows: Rows) -> Model:
        return self

    def predict(self, rows: Rows, series: list[Series]) -> np.ndarray:
        raise NotImplementedError


class Naive(Model):
    name, label = "naive", "Last week repeated"

    def predict(self, rows, series):
        return np.array([series[s].qty[o] for s, o in zip(rows.series, rows.origin, strict=True)], dtype=float)


class SeasonalNaive(Model):
    """Same week last year; the 4-week average when there is no year of history."""

    name, label = "seasonal_naive", "Same week last year"

    def predict(self, rows, series):
        out = []
        for s, o, h in zip(rows.series, rows.origin, rows.h, strict=True):
            q = series[s].qty
            j = o + h - 52
            out.append(q[j] if j >= 0 else q[max(0, o - 3) : o + 1].mean())
        return np.array(out, dtype=float)


class MovingAverage(Model):
    name, label = "moving_average", "8-week average"

    def predict(self, rows, series):
        return np.array([series[s].qty[max(0, o - 7) : o + 1].mean() for s, o in zip(rows.series, rows.origin, strict=True)], dtype=float)


class Ridge(Model):
    """Linear regression on log(1 + scaled demand) with the same features (missing values: training medians)."""

    name, label = "ridge", "Ridge regression"

    def fit(self, rows):
        from sklearn.linear_model import Ridge as SkRidge  # noqa: PLC0415

        ok = ~np.isnan(rows.y)
        X = rows.X[ok]
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)  # all-missing columns (e.g. no year of history yet)
            self.med = np.nanmedian(X, axis=0)
        self.med = np.where(np.isnan(self.med), 0, self.med)
        Xf = np.where(np.isnan(X), self.med, X)
        self.mu, self.sd = Xf.mean(0), Xf.std(0) + 1e-9
        y = np.log1p(rows.y[ok] / rows.scale[ok])
        self.m = SkRidge(alpha=3.0).fit((Xf - self.mu) / self.sd, y)
        resid = y - self.m.predict((Xf - self.mu) / self.sd)
        self.smear = float(np.mean(np.exp(resid)))  # Duan's smearing: unbiased back-transform
        return self

    def predict(self, rows, series):
        Xf = np.where(np.isnan(rows.X), self.med, rows.X)
        z = self.m.predict((Xf - self.mu) / self.sd)
        return np.maximum(0.0, (np.exp(z) * self.smear - 1)) * rows.scale


class XGBoost(Model):
    """Gradient-boosted trees, Tweedie loss (many zero weeks, long right tail; predicts a mean, which the
    interval simulation needs). Shallow trees (depth 3, min child weight 20): on a validation period of the
    development data they were slightly better than depth 5 / 5 (WAPE 0.494 vs 0.501); on the evaluation
    catalogue the two are within 0.001 (docs/evaluation/forecasting.md), so the simpler trees are kept."""

    name, label = "xgboost", "XGBoost (global)"
    PARAMS = {"objective": "reg:tweedie", "tweedie_variance_power": 1.3, "max_depth": 3, "eta": 0.05, "subsample": 0.8,
              "colsample_bytree": 0.8, "min_child_weight": 20, "lambda": 1.0, "nthread": 4, "seed": 0}
    ROUNDS = 300

    def fit(self, rows):
        import xgboost as xgb  # noqa: PLC0415

        ok = ~np.isnan(rows.y)
        d = xgb.DMatrix(rows.X[ok], label=rows.y[ok] / rows.scale[ok], feature_names=rows.names)
        self.booster = xgb.train(self.PARAMS, d, num_boost_round=self.ROUNDS)
        return self

    def predict(self, rows, series):
        import xgboost as xgb  # noqa: PLC0415

        return self.booster.predict(xgb.DMatrix(rows.X, feature_names=rows.names)) * rows.scale

    def importance(self, top: int = 12) -> list[tuple[str, float]]:
        g = self.booster.get_score(importance_type="gain")
        tot = sum(g.values()) or 1.0
        return sorted(((k, v / tot) for k, v in g.items()), key=lambda x: -x[1])[:top]


ALL_MODELS = [Naive, SeasonalNaive, MovingAverage, Ridge, XGBoost]
BASELINES = {"naive", "seasonal_naive", "moving_average"}
