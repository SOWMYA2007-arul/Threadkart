import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { ClipboardList, ExternalLink, Truck } from 'lucide-react';
import { sellerOrderUpdateSchema, type OrderStatus } from '@threadkart/shared';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Alert, Badge, Card, EmptyState } from '../../components/ui/Feedback';
import { TextField } from '../../components/ui/Field';
import { PageLoader } from '../../components/ui/Spinner';
import { toast } from '../../components/ui/Toaster';
import { api, ApiError } from '../../lib/api';
import { formatINR, formatQty } from '../../lib/format';
import { NotFoundPage } from '../../pages/StatusPages';
import { StatusBadge, StatusTimeline } from '../commerce/components/Bits';
import { Chips, dateTime, PageHeader, Pager, ReasonInput, Table } from '../dashboard/kit';
import { useSellerOrder, useSellerOrders, type SellerOrderDetail } from './api';

const FILTERS: { value: OrderStatus; label: string }[] = [
  { value: 'CONFIRMED', label: 'To prepare' },
  { value: 'PROCESSING', label: 'To ship' },
  { value: 'SHIPPED', label: 'In transit' },
  { value: 'DELIVERED', label: 'Delivered' },
  { value: 'RETURN_REQUESTED', label: 'Returns' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export function SellerOrdersPage() {
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') as OrderStatus | null) ?? null;
  const page = Number(params.get('page')) || 1;
  const { data, isPending, error } = useSellerOrders(status, page);
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Seller dashboard" title="Orders">Only your part of each order is shown. Buyers’ contact details appear on the packing address only.</PageHeader>
      <Chips options={FILTERS} value={status} onChange={(v) => setParams(v ? { status: v } : {})} />
      {isPending ? <PageLoader /> : error ? <Alert tone="error">{(error as Error).message}</Alert> : (
        <>
          <Table head={['Order', 'Placed', 'Ship to', 'Items', 'Total', 'Status']} empty={data.items.length === 0 && <EmptyState icon={<ClipboardList className="size-6" />} title="No orders here yet" />}>
            {data.items.map((o) => (
              <tr key={o.id} className="hover:bg-cream/50">
                <td className="px-4 py-3"><Link to={`/seller/orders/${o.id}`} className="font-semibold whitespace-nowrap text-neel-800 hover:underline">{o.orderNumber}</Link></td>
                <td className="px-4 py-3 whitespace-nowrap text-muted">{dateTime(o.placedAt)}</td>
                <td className="px-4 py-3">{o.customerFirstName}, {o.city}</td>
                <td className="px-4 py-3 tabular-nums">{o.itemCount}</td>
                <td className="px-4 py-3 tabular-nums">{formatINR(o.total)}</td>
                <td className="px-4 py-3"><StatusBadge status={o.status} /> {o.openReturns > 0 && <Badge tone="haldi">{o.openReturns} return</Badge>}</td>
              </tr>
            ))}
          </Table>
          <Pager page={data.page} pageCount={data.pageCount} onPage={(p) => setParams({ ...(status ? { status } : {}), page: String(p) })} />
        </>
      )}
    </div>
  );
}

export function SellerOrderDetailPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const { data: o, isPending, error } = useSellerOrder(id);
  const [shipping, setShipping] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  if (isPending) return <PageLoader />;
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (error) return <Alert tone="error">{(error as Error).message}</Alert>;

  const set = (order: SellerOrderDetail) => {
    qc.setQueryData(['seller', 'order', order.id], order);
    void qc.invalidateQueries({ queryKey: ['seller', 'orders'] });
    void qc.invalidateQueries({ queryKey: ['seller', 'analytics'] });
  };
  const move = async (status: 'PROCESSING' | 'DELIVERED') => {
    setBusy(status);
    try {
      set((await api<{ order: SellerOrderDetail }>(`/seller/orders/${o.id}/status`, { method: 'POST', body: { status } })).order);
      toast.success(status === 'PROCESSING' ? 'Marked as being prepared. The buyer has been told.' : 'Marked as delivered.');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const a = o.shippingAddress;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow={<Link to="/seller/orders" className="hover:underline">← Orders</Link>} title={o.orderNumber} actions={<StatusBadge status={o.status} />}>
        Placed {dateTime(o.placedAt)}{o.invoiceNumber ? ` · Invoice ${o.invoiceNumber}` : ''}
      </PageHeader>

      {o.nextActions.length > 0 && (
        <Card className="flex flex-wrap items-center gap-3 border-neel-100 bg-neel-50 p-4">
          <p className="mr-auto text-sm font-semibold text-neel-900">
            {o.status === 'CONFIRMED' ? 'Paid and ready for you to prepare.' : o.status === 'PROCESSING' ? 'Packed? Add tracking to mark it shipped.' : 'Confirm delivery once the courier shows it delivered.'}
          </p>
          {o.nextActions.includes('PROCESSING') && <Button variant="secondary" loading={busy === 'PROCESSING'} onClick={() => move('PROCESSING')}>Start preparing</Button>}
          {o.nextActions.includes('SHIPPED') && <Button icon={<Truck className="size-4" />} onClick={() => setShipping(true)}>Mark shipped</Button>}
          {o.nextActions.includes('DELIVERED') && <Button loading={busy === 'DELIVERED'} onClick={() => move('DELIVERED')}>Mark delivered</Button>}
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          <Card className="p-5">
            <h2 className="font-sans text-base font-bold">Items</h2>
            <ul className="mt-3 divide-y divide-line">
              {o.items.map((it) => (
                <li key={it.id} className="flex gap-3 py-3 text-sm">
                  {it.image ? <img src={it.image} alt="" className="size-14 rounded-md object-cover" /> : <span className="size-14 rounded-md bg-cream-200" />}
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{it.productName} {it.isSwatch && <Badge tone="neel">Swatch</Badge>}</p>
                    <p className="text-muted">{it.variantLabel} · <span className="font-mono text-xs">{it.sku}</span></p>
                    <p className="text-muted">{formatQty(it.quantity, it.isSwatch ? 'PIECE' : it.priceUnit)} × {formatINR(it.unitPrice)}</p>
                  </div>
                  <p className="font-semibold tabular-nums">{formatINR(it.lineTotal)}</p>
                </li>
              ))}
            </ul>
            <dl className="mt-3 space-y-1 border-t border-line pt-3 text-sm">
              <div className="flex justify-between"><dt className="text-muted">Items (incl. {formatINR(o.taxTotal)} GST)</dt><dd className="tabular-nums">{formatINR(o.subtotal)}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Shipping charged</dt><dd className="tabular-nums">{formatINR(o.shipping)}</dd></div>
            </dl>
          </Card>
          {o.returns.length > 0 && <ReturnsCard o={o} onChange={() => qc.invalidateQueries({ queryKey: ['seller'] })} />}
        </div>
        <div className="space-y-6">
          <Card className="p-5 text-sm">
            <h2 className="font-sans text-base font-bold">Ship to</h2>
            <address className="mt-2 leading-relaxed not-italic">
              <strong>{a.recipientName}</strong><br />{a.line1}{a.line2 && <><br />{a.line2}</>}{a.landmark && <><br />Near {a.landmark}</>}<br />{a.city}, {a.state} {a.postalCode}<br />{a.phone}
            </address>
          </Card>
          {o.shipment && (
            <Card className="p-5 text-sm">
              <h2 className="font-sans text-base font-bold">Shipment</h2>
              <p className="mt-2">{o.shipment.carrier} · <span className="font-mono">{o.shipment.trackingNumber}</span></p>
              {o.shipment.trackingUrl && <a href={o.shipment.trackingUrl} target="_blank" rel="noreferrer noopener" className="mt-1 inline-flex items-center gap-1 font-semibold text-neel-800 hover:underline">Track <ExternalLink className="size-3.5" /></a>}
              {o.shipment.estimatedDelivery && <p className="mt-1 text-muted">Expected by {new Date(o.shipment.estimatedDelivery).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</p>}
            </Card>
          )}
          <Card className="p-5"><StatusTimeline status={o.status} history={o.history} /></Card>
        </div>
      </div>
      {shipping && <ShipDialog o={o} onClose={() => setShipping(false)} onDone={set} />}
    </div>
  );
}

function ShipDialog({ o, onClose, onDone }: { o: SellerOrderDetail; onClose: () => void; onDone: (o: SellerOrderDetail) => void }) {
  const [f, setF] = useState({ carrier: '', trackingNumber: '', trackingUrl: '', estimatedDelivery: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const parsed = sellerOrderUpdateSchema.safeParse({ status: 'SHIPPED', ...f });
    if (!parsed.success) return setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    setBusy(true);
    try {
      onDone((await api<{ order: SellerOrderDetail }>(`/seller/orders/${o.id}/status`, { method: 'POST', body: parsed.data })).order);
      toast.success('Marked as shipped. The buyer has been emailed the tracking details.');
      onClose();
    } catch (err) {
      setErrors({ trackingNumber: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title={`Ship ${o.orderNumber}`}>
      <div className="space-y-4">
        <TextField label="Courier" value={f.carrier} onChange={(e) => setF({ ...f, carrier: e.target.value })} placeholder="e.g. Delhivery, India Post" list="carriers" autoFocus />
        <datalist id="carriers">{['Delhivery', 'Blue Dart', 'DTDC', 'India Post', 'Ekart', 'Shadowfax', 'Xpressbees'].map((c) => <option key={c} value={c} />)}</datalist>
        <TextField label="Tracking / AWB number" value={f.trackingNumber} onChange={(e) => setF({ ...f, trackingNumber: e.target.value })} error={errors.trackingNumber} />
        <TextField label="Tracking link" value={f.trackingUrl} onChange={(e) => setF({ ...f, trackingUrl: e.target.value })} error={errors.trackingUrl} optional placeholder="https://" />
        <TextField label="Expected delivery" type="date" value={f.estimatedDelivery} onChange={(e) => setF({ ...f, estimatedDelivery: e.target.value })} optional />
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={submit} loading={busy}>Mark shipped</Button></div>
      </div>
    </Dialog>
  );
}

function ReturnsCard({ o, onChange }: { o: SellerOrderDetail; onChange: () => void }) {
  const [deciding, setDeciding] = useState<{ id: string; decision: 'APPROVE' | 'REJECT' | 'RECEIVE' } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const item = (id: string) => o.items.find((i) => i.id === id);
  const submit = async () => {
    if (!deciding) return;
    if (deciding.decision === 'REJECT' && !note.trim()) return toast.error('Tell the customer why.');
    setBusy(true);
    try {
      await api(`/seller/returns/${deciding.id}`, { method: 'POST', body: { decision: deciding.decision, note: note.trim() || undefined } });
      toast.success({ APPROVE: 'Return approved. The buyer will send it back.', REJECT: 'Return declined.', RECEIVE: 'Received: stock restored and refund issued.' }[deciding.decision]);
      setDeciding(null);
      setNote('');
      onChange();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const tone = { REQUESTED: 'haldi', APPROVED: 'neel', REJECTED: 'madder', REFUNDED: 'leaf' } as const;
  return (
    <Card className="p-5">
      <h2 className="font-sans text-base font-bold">Returns</h2>
      <ul className="mt-3 divide-y divide-line text-sm">
        {o.returns.map((r) => {
          const it = item(r.orderItemId);
          return (
            <li key={r.id} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-semibold">{it?.productName} · {r.quantity} {it && formatQty(r.quantity, it.priceUnit).split(' ')[1]}</p>
                <Badge tone={tone[r.status]}>{r.status === 'APPROVED' ? 'Awaiting parcel' : r.status.charAt(0) + r.status.slice(1).toLowerCase()}</Badge>
                {r.refundAmount !== null && <span className="text-leaf-700">Refunded {formatINR(r.refundAmount)}</span>}
              </div>
              <p className="text-muted">“{r.reason}”{r.sellerNote ? ` · Your note: ${r.sellerNote}` : ''}</p>
              {r.status === 'REQUESTED' && <div className="flex gap-2"><Button size="sm" onClick={() => setDeciding({ id: r.id, decision: 'APPROVE' })}>Approve</Button><Button size="sm" variant="danger" onClick={() => setDeciding({ id: r.id, decision: 'REJECT' })}>Decline</Button></div>}
              {r.status === 'APPROVED' && <Button size="sm" onClick={() => setDeciding({ id: r.id, decision: 'RECEIVE' })}>Parcel received – refund</Button>}
            </li>
          );
        })}
      </ul>
      {deciding && (
        <Dialog open onClose={() => setDeciding(null)} title={{ APPROVE: 'Approve return', REJECT: 'Decline return', RECEIVE: 'Confirm parcel received' }[deciding.decision]}>
          <div className="space-y-4">
            {deciding.decision === 'RECEIVE' && <Alert tone="info">This puts the fabric back in stock and refunds the buyer for the returned quantity.</Alert>}
            <ReasonInput value={note} onChange={setNote} label={deciding.decision === 'REJECT' ? 'Reason (shown to the buyer)' : 'Note to the buyer'} required={deciding.decision === 'REJECT'} />
            <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setDeciding(null)}>Cancel</Button><Button onClick={submit} loading={busy} variant={deciding.decision === 'REJECT' ? 'accent' : 'primary'}>Confirm</Button></div>
          </div>
        </Dialog>
      )}
    </Card>
  );
}
