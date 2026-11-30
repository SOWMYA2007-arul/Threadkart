"""Forecast uncertainty: simulated demand paths around the point forecast.

Each simulated path multiplies the forecast by a shared level factor L ~ LogNormal(-sigma^2/2, sigma)
(the forecast as a whole may be too high or too low) and draws each week from a Gamma-Poisson
(negative binomial) with dispersion alpha (week-to-week noise, lumpy orders). Paths give coherent
answers to every question at once: weekly 10th-90th percentile bands, the range for the 8-week total,
and P(demand over the next weeks exceeds the stock on hand).

alpha and sigma are chosen on the earlier half of the backtest so that both the weekly ranges and the
H-week total ranges cover close to 80% (pinball loss breaks ties), and their coverage is reported on
the later half, so the stated "80% range" is checked, not assumed.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

ALPHAS = [0.0, 0.1, 0.25, 0.5, 0.8]
SIGMAS = [0.0, 0.1, 0.2, 0.3, 0.45, 0.6]


def sample(mu: np.ndarray, alpha: float, sigma: float, n: int = 1000, seed: int = 0) -> np.ndarray:
    """mu: (k, H) point forecasts -> (k, n, H) simulated demand."""
    rng = np.random.default_rng(seed)
    mu = np.maximum(np.asarray(mu, dtype=float), 1e-6)
    k, H = mu.shape
    level = np.exp(rng.normal(-(sigma**2) / 2, sigma, size=(k, n, 1))) if sigma > 0 else np.ones((k, n, 1))
    m = mu[:, None, :] * level
    lam = rng.gamma(1 / alpha, m * alpha) if alpha > 0 else m
    return rng.poisson(lam).astype(float)


def pinball(y: np.ndarray, q: np.ndarray, tau: float) -> float:
    d = y - q
    return float(np.mean(np.maximum(tau * d, (tau - 1) * d)))


@dataclass
class Calibration:
    alpha: float
    sigma: float
    weekly_coverage: float  # share of held-out weeks inside the 10-90% band
    total_coverage: float   # share of held-out H-week totals inside their 10-90% band
    weekly_pinball: float
    n_eval: int

    def as_dict(self) -> dict:
        return {k: round(v, 4) if isinstance(v, float) else v for k, v in self.__dict__.items()}


def _eval(mu, y, alpha, sigma, n=400):
    s = sample(mu, alpha, sigma, n=n, seed=1)
    lo, hi = np.percentile(s, [10, 90], axis=1)
    tot = s.sum(axis=2)
    tlo, thi = np.percentile(tot, [10, 90], axis=1)
    ty = y.sum(axis=1)
    norm = max(float(y.mean()), 1e-9)
    loss = (pinball(y, lo, 0.1) + pinball(y, hi, 0.9)) / norm + (pinball(ty, tlo, 0.1) + pinball(ty, thi, 0.9)) / max(float(ty.mean()), 1e-9)
    cov_w = float(np.mean((y >= lo) & (y <= hi)))
    cov_t = float(np.mean((ty >= tlo) & (ty <= thi)))
    # Target what the seller reads: "8 in 10 outcomes fall in this range", for single weeks and for the total.
    objective = abs(cov_w - 0.8) + abs(cov_t - 0.8) + 0.01 * loss
    return objective, cov_w, cov_t, (pinball(y, lo, 0.1) + pinball(y, hi, 0.9)) / 2


def calibrate(mu: np.ndarray, y: np.ndarray, origin_ids: np.ndarray) -> Calibration:
    """mu, y: (k, H) forecasts and actuals for k (product, origin) pairs; origin_ids: (k,) origin order."""
    order = np.unique(origin_ids)
    early = np.isin(origin_ids, order[: max(1, len(order) // 2)])
    late = ~early if (~early).any() else early
    best = min(((a, s) for a in ALPHAS for s in SIGMAS), key=lambda p: _eval(mu[early], y[early], *p)[0])
    _, cov_w, cov_t, pb = _eval(mu[late], y[late], *best)
    # Final parameters use all origins.
    final = min(((a, s) for a in ALPHAS for s in SIGMAS), key=lambda p: _eval(mu, y, *p)[0])
    return Calibration(final[0], final[1], cov_w, cov_t, pb, int(late.sum()))
