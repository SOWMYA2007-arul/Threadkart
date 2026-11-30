import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { MessageSquareWarning, PackageSearch, Radar, ShieldCheck, Star } from 'lucide-react';
import { Alert, Card } from '../../components/ui/Feedback';
import { PageLoader } from '../../components/ui/Spinner';
import { api } from '../../lib/api';
import { formatINR } from '../../lib/format';
import { DataDetails, PageHeader, StatTile, TrendChart } from '../dashboard/kit';
import type { AdminOverview } from './api';

export function AdminHomePage() {
  const { data, isPending, error } = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api<AdminOverview>('/admin/overview') });
  if (isPending) return <PageLoader />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const queues = [
    { n: data.queues.sellers, label: 'sellers awaiting approval', to: '/admin/sellers?status=PENDING', Icon: ShieldCheck },
    { n: data.queues.products, label: 'listings to review', to: '/admin/catalogue', Icon: PackageSearch },
    { n: data.queues.reviews, label: 'reviews held for moderation', to: '/admin/catalogue?tab=reviews', Icon: Star },
    { n: data.queues.disputes, label: 'open disputes', to: '/admin/orders?tab=disputes', Icon: MessageSquareWarning },
  ];
  const m = data.last30Days;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Admin console" title="Platform overview">Paid orders only. Figures are platform-wide totals; no individual browsing data is shown.</PageHeader>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {queues.map(({ n, label, to, Icon }) => (
          <Link key={label} to={to} className={`flex items-center gap-3 rounded-xl border p-4 text-sm font-semibold transition-colors ${n ? 'border-haldi-100 bg-haldi-50 text-haldi-700 hover:border-haldi-400' : 'border-line bg-white text-muted hover:border-neel-200'}`}>
            <Icon className="size-5 shrink-0" /> <span className="font-display text-2xl tabular-nums">{n}</span> {label}
          </Link>
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label="GMV · 30 days" value={formatINR(m.gmv)} sub={`${m.orders} paid orders · ${m.today} today`} />
        <StatTile label="Refunds · 30 days" value={formatINR(m.refunds)} />
        <StatTile label="Live listings" value={data.activeProducts.toLocaleString('en-IN')} />
        <StatTile label="Customers / sellers" value={`${data.users.customers.toLocaleString('en-IN')} / ${data.users.sellers}`} sub={`${data.users.admins} admin${data.users.admins === 1 ? '' : 's'}`} />
      </div>
      <Card className="p-5 sm:p-6">
        <h2 className="font-sans text-base font-bold">Gross merchandise value per day · last 30 days</h2>
        <div className="mt-4"><TrendChart data={data.daily} dataKey="gmv" /></div>
        <DataDetails rows={data.daily} columns={[{ key: 'date', label: 'Date' }, { key: 'gmv', label: 'GMV', money: true }, { key: 'orders', label: 'Orders' }]} />
      </Card>
      <Link to="/admin/demand" className="flex items-center gap-3 rounded-xl border border-line bg-white p-4 text-sm hover:border-neel-200">
        <Radar className="size-5 shrink-0 text-neel-800" />
        <span><span className="font-semibold">Demand intelligence</span> <span className="text-muted">· what shoppers search for, can’t find and buy, with sourcing suggestions (aggregated; small groups are never shown)</span></span>
      </Link>
    </div>
  );
}
