import { useState } from 'react';
import { Link } from 'react-router';
import { Alert, Card, EmptyState } from '../../components/ui/Feedback';
import { PageLoader } from '../../components/ui/Spinner';
import { formatINR } from '../../lib/format';
import { StatusBadge } from '../commerce/components/Bits';
import { Chips, DataDetails, PageHeader, RankBars, StatTile, TrendChart } from '../dashboard/kit';
import { useSellerAnalytics } from './api';
import type { OrderStatus } from '@threadkart/shared';
import { LineChart } from 'lucide-react';

const RANGES = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '12 months' },
] as const;

export function SellerAnalyticsPage() {
  const [days, setDays] = useState<(typeof RANGES)[number]['value']>('30');
  const { data: a, isPending, error, isPlaceholderData } = useSellerAnalytics(Number(days));
  if (isPending) return <PageLoader />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const label = RANGES.find((r) => r.value === days)!.label;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Seller dashboard" title="Sales analytics">Your shop’s own orders only. For expected demand and stock-out risk, see <Link to="/seller/forecasts" className="font-semibold text-neel-800 hover:underline">Demand forecasts</Link>.</PageHeader>
      <Chips options={RANGES} value={days} onChange={(v) => v && setDays(v)} allLabel={null} />
      <div className={`space-y-6 transition-opacity ${isPlaceholderData ? 'opacity-60' : ''}`}>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile label={`Revenue · ${label}`} value={formatINR(a.totals.revenue)} sub="Goods value incl. GST" />
          <StatTile label="Orders" value={a.totals.orders} />
          <StatTile label="Metres / units sold" value={a.totals.units.toLocaleString('en-IN')} sub="Excludes swatches" />
          <StatTile label="Refunded" value={formatINR(a.totals.refunds)} sub={`${a.totals.cancelled} cancelled order${a.totals.cancelled === 1 ? '' : 's'}`} />
        </div>
        {a.totals.orders === 0 ? (
          <Card><EmptyState icon={<LineChart className="size-6" />} title="No paid orders in this period">When customers buy your fabrics, revenue and best-sellers appear here.</EmptyState></Card>
        ) : (
          <>
            <div className="grid gap-6 xl:grid-cols-2">
              <Card className="p-5 sm:p-6">
                <h2 className="font-sans text-base font-bold">Revenue per day</h2>
                <div className="mt-4"><TrendChart data={a.daily} dataKey="revenue" /></div>
              </Card>
              <Card className="p-5 sm:p-6">
                <h2 className="font-sans text-base font-bold">Orders per day</h2>
                <div className="mt-4"><TrendChart data={a.daily} dataKey="orders" money={false} /></div>
              </Card>
            </div>
            <DataDetails rows={a.daily} columns={[{ key: 'date', label: 'Date' }, { key: 'revenue', label: 'Revenue', money: true }, { key: 'orders', label: 'Orders' }]} />
            <div className="grid gap-6 xl:grid-cols-[3fr_2fr]">
              <Card className="p-5 sm:p-6">
                <h2 className="font-sans text-base font-bold">Top fabrics by revenue</h2>
                <div className="mt-4"><RankBars data={a.topProducts.map((p) => ({ name: p.name, value: p.revenue }))} /></div>
                <ul className="mt-3 space-y-1 text-sm text-muted">
                  {a.topProducts.map((p) => <li key={p.productId} className="flex justify-between gap-3"><span className="truncate">{p.name}</span><span className="tabular-nums">{p.quantity.toLocaleString('en-IN')} sold · {formatINR(p.revenue)}</span></li>)}
                </ul>
              </Card>
              <Card className="p-5 sm:p-6">
                <h2 className="font-sans text-base font-bold">Orders by status</h2>
                <ul className="mt-4 divide-y divide-line text-sm">
                  {Object.entries(a.byStatus).sort((x, y) => y[1] - x[1]).map(([s, n]) => (
                    <li key={s} className="flex items-center justify-between py-2"><StatusBadge status={s as OrderStatus} /><span className="font-semibold tabular-nums">{n}</span></li>
                  ))}
                </ul>
              </Card>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
