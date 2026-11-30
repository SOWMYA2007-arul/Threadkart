/** Seller demand forecasts: which products may run out, what demand to expect, and why. Estimates, never guarantees. */
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Info, TrendingUp } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { ForecastInsight, ForecastRisk, ForecastRunInfo, SellerForecastDetail, SellerForecastList, SellerForecastRow } from '@threadkart/shared';
import { Alert, Badge, Card, EmptyState } from '../../components/ui/Feedback';
import { PageLoader } from '../../components/ui/Spinner';
import { api } from '../../lib/api';
import { DataDetails, PageHeader, SERIES, StatTile, Table, dateTime, shortDate } from '../dashboard/kit';
import { FORECAST, ForecastChart, Legend, type ChartPoint } from './ForecastChart';

const UNIT = { METRE: 'm', PIECE: 'pcs', SET: 'sets' } as const;
const n0 = (n: number) => Math.round(n).toLocaleString('en-IN');
const RISK_TONE: Record<ForecastRisk, 'madder' | 'haldi' | 'leaf'> = { HIGH: 'madder', MEDIUM: 'haldi', LOW: 'leaf' };
const RISK_LABEL: Record<ForecastRisk, string> = { HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function RunNote({ run }: { run: ForecastRunInfo }) {
  return (
    <>
      {run.usesSynthetic && (
        <Alert tone="warning" title="Demo forecast: based on simulated sales history">
          ThreadKart doesn’t have enough real orders yet, so these forecasts were trained on clearly labelled simulated sales. They show how the tool works; they say nothing about your real customers.
        </Alert>
      )}
      <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted">
        <Info className="size-4" />
        Model: <span className="font-semibold text-ink">{run.modelLabel}</span> · history to {shortDate(run.historyTo)} · updated {dateTime(run.finishedAt)}.
        Forecasts are estimates with a likely range, not guarantees.
      </p>
    </>
  );
}

export function SellerForecastsPage() {
  const { data, isPending, error } = useQuery({ queryKey: ['seller', 'forecasts'], queryFn: () => api<SellerForecastList>('/seller/forecasts') });
  if (isPending) return <PageLoader label="Loading forecasts" />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const H = data.run?.horizonWeeks ?? 8;
  const count = (r: ForecastRisk) => data.products.filter((p) => p.risk === r).length;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Seller dashboard" title="Demand forecasts">
        Expected demand for the next {H} weeks per product (all colours together), with a likely range and the chance of running out at your current stock.
      </PageHeader>
      {!data.run ? (
        <EmptyState icon={<TrendingUp className="size-8" />} title="No forecast yet">{data.reason}</EmptyState>
      ) : (
        <>
          <RunNote run={data.run} />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile label="High run-out risk" value={count('HIGH')} sub="50%+ chance stock runs out" highlight={count('HIGH') > 0} />
            <StatTile label="Medium risk" value={count('MEDIUM')} sub="20–50% chance" />
            <StatTile label="Low risk" value={count('LOW')} sub="under 20% chance" />
            <StatTile label="Not forecast" value={data.withoutForecast} sub="too little sales history" />
          </div>
          <Table
            head={['Product', 'In stock', `Next ${H} weeks`, `vs last ${H} weeks`, 'Run-out risk', 'What to look at']}
            empty={!data.products.length ? <p className="p-6 text-center text-sm text-muted">None of your active products has enough sales history yet.</p> : undefined}
          >
            {data.products.map((p) => <Row key={p.productId} p={p} />)}
          </Table>
          <p className="text-xs text-muted">Run-out risk assumes no new stock arrives during the {H} weeks. “Next {H} weeks” starts with the current week.</p>
        </>
      )}
    </div>
  );
}

function Row({ p }: { p: SellerForecastRow }) {
  const u = UNIT[p.unit];
  return (
    <tr className="hover:bg-cream/50">
      <td className="px-4 py-2.5">
        <Link to={`/seller/forecasts/${p.productId}`} className="flex items-center gap-3 font-semibold hover:text-neel-800">
          {p.image ? <img src={p.image} alt="" className="size-10 shrink-0 rounded-lg object-cover" /> : <span className="size-10 shrink-0 rounded-lg bg-cream" />}
          <span className="line-clamp-2">{p.name}</span>
        </Link>
      </td>
      <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{n0(p.stock)} {u}</td>
      <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
        <span className="font-semibold">{n0(p.expected)} {u}</span>
        <span className="block text-xs text-muted">likely {n0(p.lower)}–{n0(p.upper)}</span>
      </td>
      <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">{p.changePct === null ? '—' : `${p.changePct > 0 ? '+' : ''}${p.changePct}%`}</td>
      <td className="whitespace-nowrap px-4 py-2.5">
        <Badge tone={RISK_TONE[p.risk]}>{RISK_LABEL[p.risk]} · {Math.round(p.stockoutProb * 100)}%</Badge>
        {p.stockoutWeek && <span className="block text-xs text-muted">around {shortDate(p.stockoutWeek)}</span>}
      </td>
      <td className="px-4 py-2.5 text-sm">{p.topInsight?.title ?? <span className="text-muted">Nothing unusual</span>}</td>
    </tr>
  );
}

function InsightList({ items }: { items: ForecastInsight[] }) {
  if (!items.length) return <p className="text-sm text-muted">Nothing unusual: demand and stock look balanced for the next weeks.</p>;
  return (
    <ul className="space-y-3">
      {items.map((i) => (
        <li key={i.kind}>
          <Alert tone={i.tone === 'warning' ? 'warning' : i.tone === 'success' ? 'success' : 'info'} title={i.title}>{i.text}</Alert>
        </li>
      ))}
    </ul>
  );
}

export function SellerForecastDetailPage() {
  const { productId } = useParams();
  const { data, isPending, error } = useQuery({ queryKey: ['seller', 'forecasts', productId], queryFn: () => api<SellerForecastDetail>(`/seller/forecasts/${productId}`) });
  if (isPending) return <PageLoader label="Loading forecast" />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const p = data.product;
  const u = UNIT[p.unit];
  const H = data.run.horizonWeeks;
  const lastActual = data.history.at(-1);
  const chart: ChartPoint[] = [
    ...data.history.map((h, i) => ({ week: h.week, actual: h.qty, ...(i === data.history.length - 1 ? { median: h.qty, range: [h.qty, h.qty] as [number, number] } : {}) })),
    ...data.forecast.map((f) => ({ week: f.week, median: f.median, range: [f.lower, f.upper] as [number, number] })),
  ];
  const season = Object.entries(data.seasonality).map(([m, v]) => ({ name: MONTHS[Number(m) - 1]!, value: Math.round(v * 100) }));
  return (
    <div className="space-y-6">
      <Link to="/seller/forecasts" className="inline-flex items-center gap-1.5 text-sm font-semibold text-neel-800 hover:underline"><ArrowLeft className="size-4" /> All forecasts</Link>
      <PageHeader eyebrow="Demand forecast" title={p.name}>
        {n0(p.stock)} {u} in stock · expected {n0(p.expected)} {u} over the next {H} weeks (likely {n0(p.lower)}–{n0(p.upper)} {u}) ·{' '}
        <Badge tone={RISK_TONE[p.risk]}>{RISK_LABEL[p.risk]} run-out risk · {Math.round(p.stockoutProb * 100)}%</Badge>
      </PageHeader>
      <RunNote run={data.run} />
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <Card className="p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-sans text-base font-bold">Weekly demand ({u})</h2>
            <Legend />
          </div>
          <p className="text-xs text-muted">Last 26 weeks sold{data.run.usesSynthetic ? ' (simulated)' : ''}, then the next {H} weeks. Shaded: 8 in 10 weeks are expected to fall inside the range.</p>
          <ForecastChart data={chart} unit={u} label={`Weekly demand for ${p.name}`} />
          {lastActual && <p className="mt-2 text-xs text-muted">The first forecast week is the current week ({shortDate(data.forecast[0]?.week ?? lastActual.week)}), including days already passed.</p>}
        </Card>
        <section className="space-y-3">
          <h2 className="font-sans text-base font-bold">What to look at</h2>
          <InsightList items={data.insights} />
        </section>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-sans text-base font-bold">Chance of running out, by week</h2>
          <p className="text-xs text-muted">Chance that demand from now until that week exceeds today’s {n0(p.stock)} {u}, if no new stock arrives.</p>
          <div style={{ height: 180 }} role="img" aria-label={`Chance of running out by week: ${data.forecast.map((f) => `${shortDate(f.week)} ${Math.round((f.stockoutRisk ?? 0) * 100)}%`).join(', ')}`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.forecast.map((f) => ({ week: f.week, risk: Math.round((f.stockoutRisk ?? 0) * 100) }))} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
                <CartesianGrid stroke="#ece6db" vertical={false} />
                <XAxis dataKey="week" tickFormatter={shortDate} tick={{ fill: '#6b645b', fontSize: 12 }} tickLine={false} axisLine={{ stroke: '#ece6db' }} />
                <YAxis domain={[0, 100]} unit="%" tick={{ fill: '#6b645b', fontSize: 12 }} tickLine={false} axisLine={false} width={44} />
                <Tooltip cursor={{ fill: '#f3ecdf' }} formatter={(v) => [`${v}%`, 'Chance of running out']} labelFormatter={(l) => `By week of ${shortDate(String(l))}`} />
                <Bar dataKey="risk" fill={FORECAST} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card className="p-5">
          <h2 className="font-sans text-base font-bold">Seasonal pattern</h2>
          {season.length ? (
            <>
              <p className="text-xs text-muted">Average weekly demand by month as % of the yearly average (100 = average), from up to two years of history.</p>
              <div style={{ height: 180 }} role="img" aria-label={`Seasonal pattern: ${season.map((s) => `${s.name} ${s.value}%`).join(', ')}`}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={season} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
                    <CartesianGrid stroke="#ece6db" vertical={false} />
                    <XAxis dataKey="name" tick={{ fill: '#6b645b', fontSize: 12 }} tickLine={false} axisLine={{ stroke: '#ece6db' }} interval={0} />
                    <YAxis unit="%" tick={{ fill: '#6b645b', fontSize: 12 }} tickLine={false} axisLine={false} width={48} />
                    <Tooltip cursor={{ fill: '#f3ecdf' }} formatter={(v) => [`${v}% of average`, 'Demand']} />
                    <Bar dataKey="value" fill={SERIES} radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <DataDetails rows={season.map((s) => ({ month: s.name, value: `${s.value}%` }))} columns={[{ key: 'month', label: 'Month' }, { key: 'value', label: '% of average' }]} />
            </>
          ) : (
            <p className="mt-2 text-sm text-muted">Needs at least a year of sales history.</p>
          )}
        </Card>
      </div>
      {data.price && (
        <Card className="p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-sans text-base font-bold">{data.price.material.charAt(0) + data.price.material.slice(1).toLowerCase()} price trend (₹ per metre)</h2>
            <Legend actualLabel="Market index" forecastLabel="Trend projection" rangeLabel="Projection range" />
          </div>
          <p className="text-xs text-muted">
            Each listing compared with its own usual price, weeks with at least 3 sellers only, shown at today’s median listing price. Trend: about {data.price.changePerYearPct > 0 ? '+' : ''}{data.price.changePerYearPct}% a year
            (range {data.price.changePerYearRangePct[0]}% to {data.price.changePerYearRangePct[1]}%). A description of the recent past, not a price prediction. Your price: ₹{n0(data.price.yours)}/m.
          </p>
          <ForecastChart
            money
            unit="₹"
            height={220}
            label="Market price index"
            data={[
              ...data.price.history.map((h, i) => ({ week: h.week, actual: h.median, ...(i === data.price!.history.length - 1 ? { median: h.median, range: [h.median, h.median] as [number, number] } : {}) })),
              ...data.price.projection.map((f) => ({ week: f.week, median: f.median, range: [f.lower, f.upper] as [number, number] })),
            ]}
          />
        </Card>
      )}
    </div>
  );
}
