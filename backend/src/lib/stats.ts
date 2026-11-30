/**
 * Trend test shared in spirit with the AI service (ai-service/demand_intelligence/stats.py):
 * conditional binomial test for "this period's count is higher than the baseline periods".
 */
import type { TrendStatus } from '@threadkart/shared';

function logChoose(n: number, k: number): number {
  return lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
}

/** Lanczos approximation of log Γ(x) for x > 0. */
function lgamma(x: number): number {
  const g = 7;
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = c[0]!;
  const t = x + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i]! / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** P(X >= k), X ~ Binomial(n, p). */
export function binomSf(k: number, n: number, p: number): number {
  if (k <= 0) return 1;
  if (k > n) return 0;
  const terms: number[] = [];
  for (let i = k; i <= n; i++) terms.push(logChoose(n, i) + i * Math.log(p) + (n - i) * Math.log1p(-p));
  const m = Math.max(...terms);
  return Math.min(1, Math.exp(m) * terms.reduce((s, t) => s + Math.exp(t - m), 0));
}

export function trendStatus(current: number, previous: number, k: number, alpha = 0.05, minChange = 25): { status: TrendStatus; changePct: number | null; p: number | null } {
  if (current < k && previous < k) return { status: 'insufficient', changePct: null, p: null };
  if (previous === 0) return { status: current >= k ? 'new' : 'insufficient', changePct: null, p: null };
  const change = ((current - previous) / previous) * 100;
  const pUp = binomSf(current, current + previous, 0.5);
  const pDown = 1 - binomSf(current + 1, current + previous, 0.5);
  let status: TrendStatus = 'steady';
  if (current >= k && pUp < alpha && change >= minChange) status = 'rising';
  else if (pDown < alpha && change <= -minChange) status = 'falling';
  return { status, changePct: Math.round(change), p: Number(pUp.toFixed(6)) };
}
