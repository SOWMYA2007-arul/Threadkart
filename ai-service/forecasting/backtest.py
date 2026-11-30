"""Rolling-origin backtest: train only on weeks before each origin, forecast the next H weeks, score.

Origins are the last weeks for which all H target weeks are known, stepping back `step` weeks
`n_origins` times (default: 6 origins, 4 weeks apart, so the last ~6 months are tested).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta

import numpy as np

from .data import Series
from .models import ALL_MODELS, BASELINES, Model, Rows, build_rows

MIN_GAIN = 0.02


@dataclass
class Scores:
    mae: float
    rmse: float
    wape: float
    mase: float
    bias: float
    by_h: list[float]  # WAPE per horizon

    def as_dict(self) -> dict:
        r = lambda x: round(float(x), 4)  # noqa: E731
        return {"mae": r(self.mae), "rmse": r(self.rmse), "wape": r(self.wape), "mase": r(self.mase), "bias": r(self.bias), "wapeByHorizon": [r(x) for x in self.by_h]}


@dataclass
class BacktestResult:
    origins: list[date]
    horizon: int
    scores: dict[str, Scores]
    selected: str
    eval_rows: Rows
    preds: dict[str, np.ndarray]
    importance: list[tuple[str, float]] = field(default_factory=list)


def score(y: np.ndarray, p: np.ndarray, h: np.ndarray, mase_scale: np.ndarray, horizon: int) -> Scores:
    e = p - y
    tot = max(float(y.sum()), 1e-9)
    ok = mase_scale > 0
    by_h = [float(np.abs(e[h == k]).sum() / max(float(y[h == k].sum()), 1e-9)) for k in range(1, horizon + 1)]
    return Scores(float(np.abs(e).mean()), float(np.sqrt((e**2).mean())), float(np.abs(e).sum() / tot),
                  float((np.abs(e[ok]) / mase_scale[ok]).mean()) if ok.any() else float("nan"), float(e.sum() / tot), by_h)


def _index(s: Series, week: date) -> int | None:
    d = (week - s.weeks[0]).days // 7
    return d if 0 <= d < len(s.weeks) else None


def run(series: list[Series], horizon: int = 8, n_origins: int = 6, step: int = 4, models=ALL_MODELS, min_history: int = 4) -> BacktestResult:
    last = max(s.weeks[-1] for s in series)
    origins = sorted(last - timedelta(weeks=horizon + step * k) for k in range(n_origins))
    train_all = build_rows(series, horizon, min_history=min_history)
    pairs = []
    for origin_week in origins:
        for i, s in enumerate(series):
            o = _index(s, origin_week)
            if o is not None and o >= min_history - 1 and o + horizon < len(s.qty):
                pairs.append((i, o))
    ev = build_rows(series, horizon, origins=pairs)
    ev_origin_week = np.array([series[i].weeks[o] for i, o in zip(ev.series, ev.origin, strict=True)])
    preds = {m.name: np.zeros(len(ev.y)) for m in models}
    importance: list[tuple[str, float]] = []
    for origin_week in origins:
        mask_ev = ev_origin_week == origin_week
        if not mask_ev.any():
            continue
        sub = _subset(ev, mask_ev)
        train_mask = np.array([w <= origin_week for w in train_all.target_week])
        tr = _subset(train_all, train_mask)
        for M in models:
            m: Model = M().fit(tr)
            preds[M.name][mask_ev] = m.predict(sub, series)
            if M.name == "xgboost" and origin_week == origins[-1]:
                importance = m.importance()
    # MASE scale: mean absolute week-to-week change in each product's history before its origin.
    scale = np.array([np.abs(np.diff(series[i].qty[: o + 1])).mean() if o >= 1 else 0.0 for i, o in zip(ev.series, ev.origin, strict=True)])
    scores = {name: score(ev.y, p, ev.h, scale, horizon) for name, p in preds.items()}
    best_baseline = min((n for n in scores if n in BASELINES), key=lambda n: scores[n].wape)
    best = min(scores, key=lambda n: scores[n].wape)
    # A learned model is only used if it beats the best baseline by at least MIN_GAIN (relative WAPE);
    # otherwise the simpler baseline is used: a 0.1% "win" is noise, not skill.
    selected = best if scores[best].wape <= (1 - MIN_GAIN) * scores[best_baseline].wape else best_baseline
    return BacktestResult(origins, horizon, scores, selected, ev, preds, importance)


def _subset(r: Rows, mask: np.ndarray) -> Rows:
    return Rows(r.X[mask], r.y[mask], r.scale[mask], r.series[mask], r.origin[mask], r.h[mask], [w for w, k in zip(r.target_week, mask, strict=True) if k], r.names)
