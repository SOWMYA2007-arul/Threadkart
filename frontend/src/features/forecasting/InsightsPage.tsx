import { useQuery } from '@tanstack/react-query';
import { ArrowDownRight, ArrowUpRight, Boxes, Lightbulb, PackagePlus, Sparkles, TrendingDown, TrendingUp } from 'lucide-react';
import { Link } from 'react-router';
import type { CategoryTrend, MarketInsights, OutlookRow } from '@threadkart/shared';
import { Alert, Badge, Card, EmptyState } from '../../components/ui/Feedback';
import { PageLoader } from '../../components/ui/Spinner';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { sizedImage } from '../../lib/images';
import { PageHeader, Table, shortDate } from '../dashboard/kit';

const pct = (x: number) => `${x >= 0 ? '+' : '−'}${Math.round(Math.abs(x) * 100)}%`;
const num = (n: number, unit: string) => `${Math.round(n).toLocaleString('en-IN')}${unit ? ` ${unit}` : ''}`;

function Change({ value, big }: { value: number; big?: boolean }) {
  const up = value >= 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn('inline-flex items-center gap-0.5 font-bold tabular-nums', up ? 'text-leaf-700' : 'text-madder-700', big ? 'text-base' : 'text-sm')}>
      <Icon className={big ? 'size-4.5' : 'size-3.5'} /> {pct(value)}
    </span>
  );
}

function OutlookList({ rows, scope, empty }: { rows: OutlookRow[]; scope: 'seller' | 'admin'; empty: string }) {
  if (!rows.length) return <p className="py-6 text-center text-sm text-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-line">
      {rows.map((r) => (
        <li key={r.productId}>
          <Link to={scope === 'seller' ? `/seller/forecasts/${r.productId}` : `/p/${r.productId}/${r.slug}`} className="flex items-center gap-3 py-3 hover:bg-cream/60">
            <div className="size-12 shrink-0 overflow-hidden rounded-lg bg-cream-200">{r.image && <img src={sizedImage(r.image, 120)} alt="" className="size-full object-cover" />}</div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{r.name}</p>
              <p className="truncate text-xs text-muted">
                {r.category}{r.seller ? ` · ${r.seller}` : ''} · {num(r.last4, r.unit)} → <span className="font-semibold text-ink">{num(r.next4, r.unit)}</span>
                <span className="text-muted"> (likely {num(r.low4, '')}–{num(r.high4, r.unit)})</span>
              </p>
              {r.reason && <span className="mt-1 inline-block rounded bg-haldi-50 px-1.5 py-0.5 text-[11px] font-semibold text-haldi-700">{r.reason}</span>}
            </div>
            <Change value={r.change} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

function CategoryBars({ rows, minSellers }: { rows: CategoryTrend[]; minSellers: number }) {
  if (!rows.length) return <p className="py-6 text-center text-sm text-muted">Not enough sellers in any category yet to show market trends without revealing one seller’s sales.</p>;
  const max = Math.max(...rows.map((r) => Math.abs(r.nextChange)), 0.05);
  return (
    <div className="space-y-2.5">
      {rows.map((c) => (
        <div key={`${c.level}-${c.slug}`} className="grid grid-cols-[minmax(0,11rem)_1fr_4.5rem_4.5rem] items-center gap-3 text-sm">
          <div className="min-w-0">
            <p className={cn('truncate', c.level === 'group' ? 'font-bold' : 'font-medium')}>{c.name}</p>
            <p className="truncate text-[11px] text-muted">{c.level === 'group' ? 'All categories in this group' : c.group}{minSellers > 1 ? '' : ` · ${c.sellers} seller${c.sellers === 1 ? '' : 's'}`}</p>
          </div>
          <div className="relative h-3 rounded-full bg-cream-200" aria-hidden>
            <span className="absolute inset-y-0 left-1/2 w-px bg-line" />
            <span
              className={cn('absolute inset-y-0 rounded-full', c.nextChange >= 0 ? 'left-1/2 bg-leaf-600' : 'right-1/2 bg-madder-500')}
              style={{ width: `${(Math.abs(c.nextChange) / max) * 50}%` }}
            />
          </div>
          <div className="text-right" title="Next 4 weeks (forecast) vs the last 4 weeks"><Change value={c.nextChange} /></div>
          <div className="text-right text-xs text-muted" title="Last 4 weeks vs the 4 weeks before">{pct(c.recentChange)} lately</div>
        </div>
      ))}
    </div>
  );
}

export function InsightsPage({ scope }: { scope: 'seller' | 'admin' }) {
  const { data, isPending, error } = useQuery({
    queryKey: [scope, 'insights'],
    queryFn: () => api<{ insights: MarketInsights | null }>(`/${scope}/insights`).then((r) => r.insights),
  });
  const header = (
    <PageHeader eyebrow={scope === 'seller' ? 'Seller dashboard' : 'Admin console'} title={scope === 'seller' ? 'Insights for next month' : 'Market insights'}>
      What’s likely to sell more in the next four weeks, what’s slowing down{scope === 'seller' ? ', how much stock to keep' : ''} and which categories are growing, from the latest demand forecast.
    </PageHeader>
  );
  if (isPending) return <PageLoader label="Loading insights" />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  if (!data) {
    return (
      <div className="space-y-6">
        {header}
        <EmptyState icon={<Lightbulb className="size-8" />} title="No forecast yet">
          Insights appear after the first demand forecast. {scope === 'admin' ? <Link to="/admin/forecasting" className="font-semibold underline">Run one from Forecasting</Link> : 'The platform runs one every day.'}
        </EmptyState>
      </div>
    );
  }
  const d = data;
  const w = `${shortDate(d.window.nextFrom)} – ${shortDate(d.window.nextTo)}`;
  const topCategory = [...d.categories].filter((c) => c.level === 'category').sort((a, b) => b.nextChange - a.nextChange)[0];
  const reorderUnits = d.stockPlan.reduce((s, r) => s + r.reorder, 0);
  return (
    <div className="space-y-6">
      {header}
      {d.run.usesSynthetic && (
        <Alert tone="warning" title="Demo insights: based on simulated sales history">
          There aren’t enough real orders yet, so the forecast behind these insights was trained on clearly labelled simulated sales. They show how the tool works, not what real customers will buy.
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="p-5">
          <p className="flex items-center gap-2 text-sm text-muted"><TrendingUp className="size-4 text-leaf-700" /> Likely to sell more</p>
          <p className="mt-1 text-3xl font-semibold">{d.rising.length}</p>
          <p className="text-xs text-muted">{scope === 'seller' ? 'of your products' : 'products'} · {w}</p>
        </Card>
        <Card className="p-5">
          <p className="flex items-center gap-2 text-sm text-muted"><TrendingDown className="size-4 text-madder-700" /> Slowing down</p>
          <p className="mt-1 text-3xl font-semibold">{d.declining.length}</p>
          <p className="text-xs text-muted">expected to sell at least 15% less</p>
        </Card>
        {scope === 'seller' ? (
          <Card className="p-5">
            <p className="flex items-center gap-2 text-sm text-muted"><PackagePlus className="size-4 text-neel-800" /> To reorder</p>
            <p className="mt-1 text-3xl font-semibold">{d.stockPlan.length}</p>
            <p className="text-xs text-muted">colours/sizes · about {reorderUnits.toLocaleString('en-IN')} units in all</p>
          </Card>
        ) : (
          <Card className="p-5">
            <p className="flex items-center gap-2 text-sm text-muted"><Sparkles className="size-4 text-haldi-700" /> Fastest-growing category</p>
            <p className="mt-1 truncate text-2xl font-semibold">{topCategory?.name ?? '—'}</p>
            <p className="text-xs text-muted">{topCategory ? `${pct(topCategory.nextChange)} expected next 4 weeks` : 'no data yet'}</p>
          </Card>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="flex items-center gap-2 font-sans text-lg font-bold"><TrendingUp className="size-5 text-leaf-700" /> Likely to sell more next month</h2>
          <p className="text-xs text-muted">Sold in the last 4 weeks → expected in the next 4 (8 in 10 chance within the range).</p>
          <OutlookList rows={d.rising} scope={scope} empty="Nothing is expected to grow by 15% or more in the next four weeks." />
        </Card>
        <Card className="p-5">
          <h2 className="flex items-center gap-2 font-sans text-lg font-bold"><TrendingDown className="size-5 text-madder-700" /> Demand is declining</h2>
          <p className="text-xs text-muted">Consider smaller restocks, a bundle or a price review for these.</p>
          <OutlookList rows={d.declining} scope={scope} empty="No product is expected to drop by 15% or more." />
        </Card>
      </div>

      {scope === 'seller' && (
        <Card className="p-5">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 font-sans text-lg font-bold"><Boxes className="size-5 text-neel-800" /> How much stock to keep</h2>
              <p className="text-xs text-muted">Keep enough for 4 weeks at the busy end of the forecast (about 2 weeks to restock plus 2 weeks’ buffer). Each colour and size gets its share of the product forecast from its recent sales.</p>
            </div>
            <Link to="/seller/inventory" className="text-sm font-semibold text-neel-800 hover:underline">Update stock →</Link>
          </div>
          <div className="mt-4">
            <Table head={['Product', 'Colour / size', 'In stock', 'Expected sales (4 wks)', 'Keep', 'Reorder', 'Lasts']} empty={d.stockPlan.length === 0 && <EmptyState title="Stock looks healthy">Every colour and size has enough for the next four weeks.</EmptyState>}>
              {d.stockPlan.map((r) => (
                <tr key={r.variantId}>
                  <td className="px-4 py-2.5"><Link to={`/seller/forecasts/${r.productId}`} className="font-semibold hover:underline">{r.name}</Link></td>
                  <td className="px-4 py-2.5 text-muted">{r.variant}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap tabular-nums">{num(r.available, r.unit)}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap tabular-nums">{num(r.next4, r.unit)}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap tabular-nums">{num(r.recommended, r.unit)}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap"><Badge tone="haldi">+{num(r.reorder, r.unit)}</Badge></td>
                  <td className={cn('px-4 py-2.5 whitespace-nowrap', (r.daysOfCover ?? 99) < 7 ? 'font-semibold text-madder-700' : 'text-muted')}>
                    {r.daysOfCover === null ? '—' : r.daysOfCover === 0 ? 'Sold out' : `${r.daysOfCover} days`}
                  </td>
                </tr>
              ))}
            </Table>
          </div>
        </Card>
      )}

      <Card className="p-5">
        <h2 className="flex items-center gap-2 font-sans text-lg font-bold"><Sparkles className="size-5 text-haldi-700" /> Which categories are becoming popular</h2>
        <p className="mb-4 text-xs text-muted">
          Bars: next 4 weeks (forecast) vs the last 4, across the whole marketplace. “Lately”: the last 4 weeks vs the 4 before.
          {d.minSellers > 1 && ` Only categories with ${d.minSellers}+ sellers are shown, so no single seller’s sales can be worked out.`}
        </p>
        <CategoryBars rows={d.categories} minSellers={d.minSellers} />
      </Card>

      <p className="text-xs text-muted">
        Forecast: {d.run.modelLabel}, trained on sales up to {shortDate(d.run.historyTo)}. Forecasts are estimates, not promises: festivals, prices and stock-outs all move demand.
      </p>
    </div>
  );
}

export const SellerInsightsPage = () => <InsightsPage scope="seller" />;
export const AdminInsightsPage = () => <InsightsPage scope="admin" />;
