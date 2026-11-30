import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { MessageSquareWarning, ScrollText, Store } from 'lucide-react';
import type { OrderDetail, OrderStatus } from '@threadkart/shared';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Alert, Badge, Card, EmptyState } from '../../components/ui/Feedback';
import { SelectField } from '../../components/ui/Field';
import { PageLoader } from '../../components/ui/Spinner';
import { toast } from '../../components/ui/Toaster';
import { api, ApiError } from '../../lib/api';
import { formatINR, formatQty } from '../../lib/format';
import { NotFoundPage } from '../../pages/StatusPages';
import { StatusBadge, SummaryRows } from '../commerce/components/Bits';
import { Chips, dateTime, PageHeader, Pager, ReasonInput, SearchBox, Table, titleCase, useDebounced } from '../dashboard/kit';
import { useAdminList, type AdminOrderRow, type AuditRow, type DisputeRow } from './api';

export function AdminOrdersPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'disputes' ? 'disputes' : 'orders';
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Admin console" title="Orders & disputes">Read-only order view for support. Fulfilment is done by each seller.</PageHeader>
      <Chips options={[{ value: 'orders', label: 'Orders' }, { value: 'disputes', label: 'Disputes' }] as const} value={tab} onChange={(v) => setParams(v === 'disputes' ? { tab: v } : {})} allLabel={null} />
      {tab === 'orders' ? <OrdersList /> : <Disputes />}
    </div>
  );
}

const ORDER_FILTERS: { value: OrderStatus; label: string }[] = (['PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RETURNED'] as const).map((v) => ({ value: v, label: titleCase(v) }));

function OrdersList() {
  const [status, setStatus] = useState<OrderStatus | null>(null);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const { data, isPending, error } = useAdminList<AdminOrderRow>('/orders', { status, q: dq, page });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Chips options={ORDER_FILTERS} value={status} onChange={(v) => { setStatus(v); setPage(1); }} />
        <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Order number or email" />
      </div>
      {isPending ? <PageLoader /> : error ? <Alert tone="error">{(error as Error).message}</Alert> : (
        <>
          <Table head={['Order', 'Placed', 'Customer', 'Sellers', 'Total', 'Payment', 'Status']} empty={data.items.length === 0 && <EmptyState icon={<Store className="size-6" />} title="No orders match" />}>
            {data.items.map((o) => (
              <tr key={o.id} className="hover:bg-cream/50">
                <td className="px-4 py-3"><Link to={`/admin/orders/${o.id}`} className="font-semibold whitespace-nowrap text-neel-800 hover:underline">{o.orderNumber}</Link></td>
                <td className="px-4 py-3 whitespace-nowrap text-muted">{dateTime(o.placedAt)}</td>
                <td className="px-4 py-3">{o.customer}</td>
                <td className="px-4 py-3 tabular-nums">{o.sellers}</td>
                <td className="px-4 py-3 tabular-nums">{formatINR(o.grandTotal)}</td>
                <td className="px-4 py-3 text-xs">{o.paymentStatus ? titleCase(o.paymentStatus) : '—'}</td>
                <td className="px-4 py-3"><StatusBadge status={o.status} /></td>
              </tr>
            ))}
          </Table>
          <Pager page={data.page} pageCount={data.pageCount} onPage={setPage} />
        </>
      )}
    </>
  );
}

export function AdminOrderDetailPage() {
  const { id } = useParams();
  const { data, isPending, error } = useQuery({ queryKey: ['admin', 'order', id], queryFn: () => api<{ order: OrderDetail; customer: { name: string; email: string } }>(`/admin/orders/${id}`) });
  if (isPending) return <PageLoader />;
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;
  const { order: o, customer } = data;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow={<Link to="/admin/orders" className="hover:underline">← Orders</Link>} title={o.orderNumber} actions={<StatusBadge status={o.status} />}>
        {customer.name} · {customer.email} · placed {dateTime(o.placedAt)}
      </PageHeader>
      {o.cancelReason && <Alert tone="warning" title="Cancelled">{o.cancelReason}</Alert>}
      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-4">
          {o.sellerOrders.map((so) => (
            <Card key={so.id} className="p-5 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-sans text-base font-bold">{so.seller.name}</h2>
                <StatusBadge status={so.status} />
              </div>
              <ul className="mt-2 divide-y divide-line">
                {so.items.map((it) => <li key={it.id} className="flex justify-between gap-3 py-2"><span>{it.productName} · {it.variantLabel} · {formatQty(it.quantity, it.isSwatch ? 'PIECE' : it.priceUnit)}{it.isSwatch && ' (swatch)'}</span><span className="tabular-nums">{formatINR(it.lineTotal)}</span></li>)}
              </ul>
              {so.shipment && <p className="mt-2 text-muted">{so.shipment.carrier} · {so.shipment.trackingNumber} · {titleCase(so.shipment.status)}</p>}
              <ol className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">{so.history.map((h, i) => <li key={i}>{titleCase(h.status)} {new Date(h.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</li>)}</ol>
            </Card>
          ))}
        </div>
        <div className="space-y-4">
          <Card className="p-5"><SummaryRows s={o.summary} coupon={o.coupon} /></Card>
          <Card className="space-y-1 p-5 text-sm">
            <h2 className="font-sans text-base font-bold">Payment</h2>
            {o.payment ? <p>{titleCase(o.payment.status)} via {o.payment.provider}{o.payment.method ? ` (${o.payment.method})` : ''}{o.payment.paidAt && ` · ${dateTime(o.payment.paidAt)}`}</p> : <p className="text-muted">No payment yet</p>}
            {o.refunds.map((r, i) => <p key={i} className="text-muted">Refund {formatINR(r.amount)} · {titleCase(r.reason)} · {titleCase(r.status)}</p>)}
          </Card>
          <Card className="p-5 text-sm">
            <h2 className="font-sans text-base font-bold">Ship to</h2>
            <p className="mt-1 text-muted">{o.shippingAddress.recipientName}, {o.shippingAddress.city}, {o.shippingAddress.state} {o.shippingAddress.postalCode}</p>
          </Card>
        </div>
      </div>
    </div>
  );
}

const DISPUTE_TONE = { OPEN: 'haldi', IN_REVIEW: 'neel', RESOLVED: 'leaf', CLOSED: 'neutral' } as const;

function Disputes() {
  const [status, setStatus] = useState<DisputeRow['status'] | null>(null);
  const [page, setPage] = useState(1);
  const { data, isPending, error } = useAdminList<DisputeRow>('/disputes', { status, page });
  const [open, setOpen] = useState<DisputeRow | null>(null);
  return (
    <>
      <Chips options={(['OPEN', 'IN_REVIEW', 'RESOLVED', 'CLOSED'] as const).map((v) => ({ value: v, label: titleCase(v) }))} value={status} onChange={(v) => { setStatus(v); setPage(1); }} />
      {isPending ? <PageLoader /> : error ? <Alert tone="error">{(error as Error).message}</Alert> : data.items.length === 0 ? <Card><EmptyState icon={<MessageSquareWarning className="size-6" />} title="No disputes" /></Card> : (
        <ul className="space-y-3">
          {data.items.map((d) => (
            <Card key={d.id} className="p-4 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{d.subject} <Badge tone={DISPUTE_TONE[d.status]}>{titleCase(d.status)}</Badge></p>
                  <p className="mt-1 text-muted">{d.description}</p>
                  {d.resolution && <p className="mt-2 rounded-lg bg-leaf-50 px-3 py-2 text-leaf-700">{d.resolution}</p>}
                  <p className="mt-2 text-xs text-muted"><Link to={`/admin/orders/${d.orderId}`} className="underline">{d.orderNumber}</Link> · {d.customer}{d.seller ? ` · ${d.seller}` : ''} · {dateTime(d.createdAt)}</p>
                </div>
                {(d.status === 'OPEN' || d.status === 'IN_REVIEW') && <Button size="sm" variant="secondary" onClick={() => setOpen(d)}>Update</Button>}
              </div>
            </Card>
          ))}
        </ul>
      )}
      {data && <Pager page={data.page} pageCount={data.pageCount} onPage={setPage} />}
      {open && <DisputeDialog d={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function DisputeDialog({ d, onClose }: { d: DisputeRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<'IN_REVIEW' | 'RESOLVED' | 'CLOSED'>(d.status === 'OPEN' ? 'IN_REVIEW' : 'RESOLVED');
  const [resolution, setResolution] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (status !== 'IN_REVIEW' && !resolution.trim()) return toast.error('Record the resolution.');
    setBusy(true);
    try {
      await api(`/admin/disputes/${d.id}`, { method: 'PATCH', body: { status, resolution: resolution.trim() || undefined } });
      await qc.invalidateQueries({ queryKey: ['admin'] });
      toast.success('Dispute updated; the customer has been notified.');
      onClose();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title={d.subject}>
      <div className="space-y-4">
        <SelectField label="New status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          {d.status === 'OPEN' && <option value="IN_REVIEW">In review</option>}
          <option value="RESOLVED">Resolved</option>
          <option value="CLOSED">Closed (no action)</option>
        </SelectField>
        <ReasonInput value={resolution} onChange={setResolution} label="Resolution (shown to the customer)" required={status !== 'IN_REVIEW'} />
        <p className="text-xs text-muted">Refunds for disputes are issued by the seller’s return flow or manually in the Razorpay dashboard for now.</p>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={save} loading={busy}>Save</Button></div>
      </div>
    </Dialog>
  );
}

// ============================================================================ audit

const ACTION_PREFIXES = ['SELLER', 'PRODUCT', 'USER', 'REVIEW', 'CATEGORY', 'DISPUTE'] as const;

export function AdminAuditPage() {
  const [action, setAction] = useState<(typeof ACTION_PREFIXES)[number] | null>(null);
  const [page, setPage] = useState(1);
  const { data, isPending, error } = useAdminList<AuditRow>('/audit', { action, page });
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Admin console" title="Audit log">Every admin decision and every sensitive document view, with before/after values. Entries can’t be edited or deleted from the app.</PageHeader>
      <Chips options={ACTION_PREFIXES.map((v) => ({ value: v, label: titleCase(v) }))} value={action} onChange={(v) => { setAction(v); setPage(1); }} />
      {isPending ? <PageLoader /> : error ? <Alert tone="error">{(error as Error).message}</Alert> : (
        <>
          <Table head={['When', 'Action', 'Actor', 'Entity', 'Change']} empty={data.items.length === 0 && <EmptyState icon={<ScrollText className="size-6" />} title="No entries" />}>
            {data.items.map((a) => (
              <tr key={a.id} className="align-top">
                <td className="px-4 py-3 whitespace-nowrap text-muted">{dateTime(a.createdAt)}</td>
                <td className="px-4 py-3 font-mono text-xs font-semibold">{a.action}</td>
                <td className="px-4 py-3">{a.actor ?? 'system'}<span className="block text-xs text-muted">{a.ip}</span></td>
                <td className="px-4 py-3 text-xs">{a.entityType}<span className="block font-mono text-muted">{a.entityId?.slice(0, 8)}</span></td>
                <td className="max-w-md px-4 py-3 font-mono text-xs break-words whitespace-pre-line text-muted">{diff(a.before, a.after)}</td>
              </tr>
            ))}
          </Table>
          <Pager page={data.page} pageCount={data.pageCount} onPage={setPage} />
        </>
      )}
    </div>
  );
}

function diff(before: unknown, after: unknown): string {
  const b = (before ?? {}) as Record<string, unknown>;
  const a = (after ?? {}) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
  return keys.map((k) => (k in b && b[k] !== a[k] ? `${k}: ${JSON.stringify(b[k])} → ${JSON.stringify(a[k])}` : `${k}: ${JSON.stringify(a[k])}`)).join('\n') || '—';
}
