/** Admin: how the forecasting models compare in backtests, how honest the ranges are, and the marketplace outlook. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Play, TrendingUp } from 'lucide-react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { AdminForecastOverview } from '@threadkart/shared';
import { Button } from '../../components/ui/Button';
import { Alert, Badge, Card, EmptyState } from '../../components/ui/Feedback';
import { PageLoader } from '../../components/ui/Spinner';
import { toast } from '../../components/ui/Toaster';
import { api } from '../../lib/api';
import { DataDetails, PageHeader, RankBars, SERIES, StatTile, Table, shortDate } from '../dashboard/kit';
import { FORECAST } from './ForecastChart';
import { RunNote } from './SellerForecastsPage';

const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
const n0 = (n: number) => Math.round(n).toLocaleString('en-IN');

const FEATURE_LABEL: Record<string, string> = {
  mean13: '13-week average', mean8: '8-week average', mean4: '4-week average', lag0: 'last week', lag1: '2 weeks ago', std8: 'recent volatility', max13: '13-week high',
  ly: 'same week last year', ly3: 'around this week last year', trend: 'recent trend', promo: 'price vs usual', h: 'weeks ahead', hist_weeks: 'history length',
  log_price: 'price level', stockout0: 'stock-out days last week', stockout4: 'stock-out days, last 4 weeks', month: 'month', price_rel: 'price vs category', is_metre: 'sold per metre', woy_sin: 'time of year', woy_cos: 'time of year', wedding: 'wedding season', summer: 'summer', winter: 'winter',
};
const featureLabel = (f: string) =>
  FEATURE_LABEL[f] ??
  (f.startsWith('mat_') ? `fibre: ${f.slice(4).toLowerCase()}` : f.startsWith('cat_') ? `category: ${f.slice(4)}` : f.replace(/_lead$/, ': weeks until').replace(/_window$/, ': run-up').replace('raksha_bandhan', 'Raksha Bandhan').replace(/^(\w)/, (c) => c.toUpperCase()));

export function AdminForecastingPage() {
  const qc = useQueryClient();
  const { data, isPending, error } = useQuery({ queryKey: ['admin', 'forecasts'], queryFn: () => api<AdminForecastOverview>('/admin/forecasts') });
  const run = useMutation({
    mutationFn: () => api<{ status: string; reason?: string; selected?: string }>('/admin/forecasts/run', { method: 'POST' }),
    onSuccess: (r) => {
      if (r.status === 'SKIPPED') toast.error(r.reason ?? 'Not enough history to forecast');
      else toast.success('Forecast updated');
      void qc.invalidateQueries({ queryKey: ['admin', 'forecasts'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  // Development: write labelled SYNTHETIC sales history, then forecast, in one click.
  const demo = useMutation({
    mutationFn: async () => {
      await api('/admin/forecasts/demo-history', { method: 'POST' });
      return api<{ status: string; reason?: string }>('/admin/forecasts/run', { method: 'POST' });
    },
    onSuccess: (r) => {
      if (r.status === 'SKIPPED') toast.error(r.reason ?? 'Not enough history to forecast');
      else toast.success('Demo history created and forecast updated');
      void qc.invalidateQueries({ queryKey: ['admin', 'forecasts'] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  if (isPending) return <PageLoader label="Loading forecasts" />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const d = data;
  const actions = <Button variant="secondary" icon={<Play className="size-4" />} loading={run.isPending} onClick={() => run.mutate()}>Run now</Button>;
  if (!d.run) {
    return (
      <div className="space-y-6">
        <PageHeader eyebrow="Admin console" title="Forecasting" actions={actions} />
        <EmptyState
          icon={<TrendingUp className="size-8" />}
          title="No forecast yet"
          action={<Button loading={demo.isPending} onClick={() => demo.mutate()}>Create demo sales history &amp; forecast</Button>}
        >
          {d.reason} In development you can create two years of clearly labelled SYNTHETIC sales history and run the forecast now (about a minute; real orders are untouched).
        </EmptyState>
      </div>
    );
  }
  const H = d.run.horizonWeeks;
  const learned = d.models.filter((m) => !m.baseline);
  const bestBase = d.models.filter((m) => m.baseline).sort((a, b) => a.wape - b.wape)[0];
  const bestLearned = learned.sort((a, b) => a.wape - b.wape)[0];
  const horizon = bestBase && bestLearned ? Array.from({ length: H }, (_, i) => ({ h: `${i + 1}`, base: bestBase.wapeByHorizon[i]! * 100, learned: bestLearned.wapeByHorizon[i]! * 100 })) : [];
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Admin console" title="Forecasting" actions={actions}>
        Weekly demand per product, {H} weeks ahead, plus market price trends. Every model is tested on past weeks it never saw (rolling origin) before it is trusted.
      </PageHeader>
      <RunNote run={d.run} />

      <section>
        <h2 className="font-sans text-base font-bold">Backtest: which model forecasts best?</h2>
        <p className="text-xs text-muted">
          {d.backtest ? `Weeks ${shortDate(d.backtest.from)} – ${shortDate(d.backtest.to)}, ` : ''}6 forecast origins, 1–{H} weeks ahead. WAPE = total absolute error ÷ total sold (lower is better).
        </p>
        <div className="mt-3">
          <Table head={['Model', 'WAPE', 'MAE', 'RMSE', 'MASE', 'Bias', '']}>
            {d.models.map((m) => (
              <tr key={m.name} className={m.name === d.selected ? 'bg-neel-50/60' : undefined}>
                <td className="px-4 py-2.5 font-semibold">{m.label} {m.baseline && <span className="text-xs font-normal text-muted">baseline</span>}</td>
                <td className="px-4 py-2.5 tabular-nums font-semibold">{m.wape.toFixed(3)}</td>
                <td className="px-4 py-2.5 tabular-nums">{m.mae.toFixed(1)}</td>
                <td className="px-4 py-2.5 tabular-nums">{m.rmse.toFixed(1)}</td>
                <td className="px-4 py-2.5 tabular-nums">{m.mase.toFixed(3)}</td>
                <td className="px-4 py-2.5 tabular-nums">{m.bias > 0 ? '+' : ''}{pct(m.bias)}</td>
                <td className="px-4 py-2.5">{m.name === d.selected && <Badge tone="neel">In use</Badge>}</td>
              </tr>
            ))}
          </Table>
        </div>
        <p className="mt-2 text-sm">
          <span className="font-semibold">Why this model:</span> {d.selectedBy ?? 'lowest backtest WAPE'}
          {d.minGainPct && bestLearned && bestBase && d.selected === bestBase.name
            ? `. The best learned model (${bestLearned.label}, ${bestLearned.wape.toFixed(3)}) was ${((1 - bestLearned.wape / bestBase.wape) * 100).toFixed(1)}% better than the ${bestBase.label.toLowerCase()}, below the ${d.minGainPct}% needed to justify the more complex model.`
            : '.'}{' '}
          See docs/evaluation/forecasting.md for where the calendar features help (the run-up to festivals).
        </p>
      </section>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-sans text-base font-bold">Error by weeks ahead</h2>
            <ul className="flex gap-4 text-xs" aria-label="Legend">
              <li className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4" style={{ background: SERIES }} />{bestBase?.label}</li>
              <li className="inline-flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed" style={{ borderColor: FORECAST }} />{bestLearned?.label}</li>
            </ul>
          </div>
          <p className="text-xs text-muted">Error usually grows the further ahead the forecast; here weekly noise dominates.</p>
          <div style={{ height: 260 }} role="img" aria-label={`WAPE by weeks ahead. ${horizon.map((r) => `${r.h}: ${r.base.toFixed(1)}% vs ${r.learned.toFixed(1)}%`).join('; ')}`}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={horizon} margin={{ top: 8, right: 12, bottom: 0, left: -8 }}>
                <CartesianGrid stroke="#ece6db" vertical={false} />
                <XAxis dataKey="h" tick={{ fill: '#6b645b', fontSize: 12 }} tickLine={false} axisLine={{ stroke: '#ece6db' }} label={{ value: 'weeks ahead', position: 'insideBottomRight', offset: -2, fill: '#6b645b', fontSize: 11 }} />
                <YAxis unit="%" tick={{ fill: '#6b645b', fontSize: 12 }} tickLine={false} axisLine={false} width={48} domain={['auto', 'auto']} />
                <Tooltip formatter={(v, k) => [`${Number(v).toFixed(1)}%`, k === 'base' ? bestBase?.label : bestLearned?.label]} labelFormatter={(l) => `${l} week(s) ahead`} />
                <Line dataKey="base" stroke={SERIES} strokeWidth={2} dot={{ r: 3, fill: SERIES, strokeWidth: 0 }} isAnimationActive={false} />
                <Line dataKey="learned" stroke={FORECAST} strokeWidth={2} strokeDasharray="5 4" dot={{ r: 3, fill: FORECAST, strokeWidth: 0 }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card className="p-5">
          <h2 className="font-sans text-base font-bold">Are the “likely ranges” honest?</h2>
          <p className="text-xs text-muted">Sellers see an 80% range. Checked on backtest weeks not used to set it ({d.intervals?.heldOut ?? 0} product-origins).</p>
          {d.intervals && (
            <div className="mt-3 grid grid-cols-2 gap-3">
              <StatTile label="Single weeks inside range" value={pct(d.intervals.weeklyCoverage, 0)} sub="target 80%" />
              <StatTile label={`${H}-week totals inside range`} value={pct(d.intervals.totalCoverage, 0)} sub="target 80%" />
            </div>
          )}
          <h3 className="mt-4 font-sans text-sm font-bold">What the XGBoost model relies on</h3>
          <RankBars data={d.importance.slice(0, 8).map((f) => ({ name: featureLabel(f.feature), value: Math.round(f.share * 100) }))} height={220} />
          <p className="text-xs text-muted">Share of total split gain (%). Useful for sanity checks, not causal effects.</p>
        </Card>
      </div>

      <section>
        <h2 className="font-sans text-base font-bold">Marketplace outlook (fabrics sold per metre)</h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-3">
          <StatTile label="High run-out risk" value={d.risk.high} sub="products, 50%+ chance" highlight={d.risk.high > 0} />
          <StatTile label="Medium risk" value={d.risk.medium} sub="20–50%" />
          <StatTile label="Low risk" value={d.risk.low} sub="under 20%" />
        </div>
        <div className="mt-3">
          <Table head={['Category', 'Products', `Last ${H} weeks`, `Next ${H} weeks (sum of medians)`, 'Change', 'High risk']}>
            {d.categories.map((c) => (
              <tr key={c.category}>
                <td className="px-4 py-2.5 font-semibold">{c.category}</td>
                <td className="px-4 py-2.5 tabular-nums">{c.products}</td>
                <td className="px-4 py-2.5 tabular-nums">{n0(c.lastPeriod)} m</td>
                <td className="px-4 py-2.5 tabular-nums">{n0(c.expected)} m</td>
                <td className="px-4 py-2.5 tabular-nums">{c.lastPeriod ? `${c.expected >= c.lastPeriod ? '+' : ''}${Math.round(((c.expected - c.lastPeriod) / c.lastPeriod) * 100)}%` : '—'}</td>
                <td className="px-4 py-2.5 tabular-nums">{c.highRisk}</td>
              </tr>
            ))}
          </Table>
        </div>
        <p className="mt-2 text-xs text-muted">Category totals add up product medians (ranges can’t be added). Run-out risk assumes no new stock arrives.</p>
      </section>

      <section>
        <h2 className="font-sans text-base font-bold">Market price trends</h2>
        <p className="text-xs text-muted">Matched-listing index per fibre, weeks with at least 3 sellers; Theil–Sen trend over the last 26 weeks.</p>
        <div className="mt-3">
          <Table head={['Fibre', 'Median listing now', 'Change per year', '80% range']} empty={!d.priceTrends.length ? <p className="p-6 text-center text-sm text-muted">Not enough sellers per fibre yet.</p> : undefined}>
            {d.priceTrends.map((t) => (
              <tr key={t.material}>
                <td className="px-4 py-2.5 font-semibold">{t.material.charAt(0) + t.material.slice(1).toLowerCase()}</td>
                <td className="px-4 py-2.5 tabular-nums">₹{n0(t.market)}/m</td>
                <td className="px-4 py-2.5 tabular-nums">{t.changePerYearPct > 0 ? '+' : ''}{t.changePerYearPct}%</td>
                <td className="px-4 py-2.5 tabular-nums text-muted">{t.changePerYearRangePct[0]}% to {t.changePerYearRangePct[1]}%</td>
              </tr>
            ))}
          </Table>
        </div>
        <DataDetails rows={d.models.map((m) => ({ model: m.label, ...Object.fromEntries(m.wapeByHorizon.map((w, i) => [`h${i + 1}`, w.toFixed(3)])) }))} columns={[{ key: 'model', label: 'Model' }, ...Array.from({ length: H }, (_, i) => ({ key: `h${i + 1}`, label: `${i + 1} wk` }))]} />
      </section>
    </div>
  );
}
