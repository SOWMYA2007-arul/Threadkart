import { useEffect, useState } from 'react';
import { CheckCircle2, ChevronRight, LifeBuoy, Clock, FileText, Package, Printer, RotateCcw, Star, Truck } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDeliveryWindow, type OrderDetail, type OrderItemView, type SellerOrderView } from '@threadkart/shared';
import { Logo } from '../../../components/brand/Logo';
import { Button, ButtonLink } from '../../../components/ui/Button';
import { Dialog } from '../../../components/ui/Dialog';
import { Alert, Badge, Card, EmptyState } from '../../../components/ui/Feedback';
import { SelectField, TextField } from '../../../components/ui/Field';
import { PageLoader } from '../../../components/ui/Spinner';
import { toast } from '../../../components/ui/Toaster';
import { api, ApiError } from '../../../lib/api';
import { formatINR, formatQty, productPath } from '../../../lib/format';
import { NotFoundPage } from '../../../pages/StatusPages';
import { Countdown, StatusBadge, StatusTimeline, SummaryRows } from '../components/Bits';
import { useOrder, useOrders } from '../api';
import { usePayFlow } from '../usePayFlow';

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

export function OrdersPage() {
  const [page, setPage] = useState(1);
  const { data, isPending, error } = useOrders(page);
  useEffect(() => {
    document.title = 'Your orders · ThreadKart';
  }, []);
  if (isPending) return <PageLoader />;
  if (error) return <div className="mx-auto max-w-3xl p-6"><Alert tone="error">{(error as Error).message}</Alert></div>;
  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <Link to="/account" className="text-sm font-semibold text-neel-800 hover:underline">← My account</Link>
      <h1 className="mt-2 text-3xl font-semibold sm:text-4xl">Your orders</h1>
      {!data.items.length ? (
        <EmptyState icon={<Package className="size-6" />} title="No orders yet" action={<ButtonLink to="/collections">Start shopping</ButtonLink>} />
      ) : (
        <ul className="mt-6 space-y-3">
          {data.items.map((o) => (
            <li key={o.id}>
              <Link to={`/account/orders/${o.id}`} className="flex items-center gap-4 rounded-[var(--radius-card)] border border-line bg-white p-4 hover:border-neel-200">
                <div className="flex -space-x-3">
                  {o.images.slice(0, 3).map((src) => <img key={src} src={src} alt="" className="size-12 rounded-lg border-2 border-white object-cover" />)}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{o.orderNumber}</p>
                  <p className="text-sm text-muted">{fmtDate(o.placedAt)} · {o.itemCount} item{o.itemCount === 1 ? '' : 's'}{o.sellerCount > 1 ? ` from ${o.sellerCount} sellers` : ''}</p>
                  {o.arrivingBy && <p className="mt-0.5 flex items-center gap-1.5 text-sm font-semibold text-leaf-700"><Truck className="size-3.5" /> Arriving by {formatDeliveryWindow(o.arrivingBy, o.arrivingBy)}</p>}
                </div>
                <div className="text-right">
                  <StatusBadge status={o.status} />
                  <p className="mt-1 font-bold tabular-nums">{formatINR(o.grandTotal)}</p>
                </div>
                <ChevronRight className="size-5 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {data.pageCount > 1 && (
        <div className="mt-6 flex justify-center gap-2">
          <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <Button variant="secondary" size="sm" disabled={page >= data.pageCount} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}

function CancelDialog({ order, sellerOrder, onClose }: { order: OrderDetail; sellerOrder?: SellerOrderView; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await api<{ order: OrderDetail }>(`/orders/${order.id}/cancel`, { method: 'POST', body: { reason, sellerOrderId: sellerOrder?.id } });
      qc.setQueryData(['order', order.id], res.order);
      void qc.invalidateQueries({ queryKey: ['orders'] });
      toast.success(order.status === 'PENDING' ? 'Order cancelled.' : 'Cancelled. Your refund has been started.');
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title={sellerOrder && order.sellerOrders.length > 1 ? `Cancel items from ${sellerOrder.seller.name}?` : 'Cancel this order?'}>
      {order.status !== 'PENDING' && <p className="text-sm text-muted">You’ll get {formatINR(sellerOrder?.total ?? order.summary.grandTotal)} back to your original payment method, usually within 5–7 working days.</p>}
      <label className="mt-4 block text-sm font-semibold" htmlFor="cancel-reason">Reason</label>
      <textarea id="cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className="mt-1.5 w-full rounded-lg border border-line p-3 text-sm focus:border-neel-400 focus:outline-none" placeholder="e.g. Ordered the wrong colour" />
      {err && <Alert tone="error" className="mt-3">{err}</Alert>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>Keep order</Button>
        <Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={submit}>Cancel {sellerOrder && order.sellerOrders.length > 1 ? 'these items' : 'order'}</Button>
      </div>
    </Dialog>
  );
}

function ReturnDialog({ order, item, onClose }: { order: OrderDetail; item: OrderItemView; onClose: () => void }) {
  const qc = useQueryClient();
  const [qty, setQty] = useState(item.quantity);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await api<{ order: OrderDetail }>(`/orders/${order.id}/returns`, { method: 'POST', body: { orderItemId: item.id, quantity: qty, reason } });
      qc.setQueryData(['order', order.id], res.order);
      toast.success('Return requested. The seller will review it shortly.');
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title={`Return ${item.productName}`}>
      <label className="block text-sm font-semibold" htmlFor="ret-qty">Quantity to return</label>
      <input id="ret-qty" type="number" min={0.5} step={0.5} max={item.quantity} value={qty} onChange={(e) => setQty(Number(e.target.value))} className="mt-1.5 h-10 w-32 rounded-lg border border-line px-3 text-sm" />
      <label className="mt-4 block text-sm font-semibold" htmlFor="ret-reason">What’s wrong?</label>
      <textarea id="ret-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className="mt-1.5 w-full rounded-lg border border-line p-3 text-sm" placeholder="e.g. Colour is noticeably different from the photo" />
      <p className="mt-2 text-xs text-muted">Cut fabric can be returned within 7 days of delivery if it is faulty or not as described. Swatches can’t be returned.</p>
      {err && <Alert tone="error" className="mt-3">{err}</Alert>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>Close</Button>
        <Button loading={busy} disabled={reason.trim().length < 10 || qty <= 0} onClick={submit}>Request return</Button>
      </div>
    </Dialog>
  );
}

export function OrderDetailPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { data: o, isPending, error, refetch } = useOrder(id);
  const flow = usePayFlow();
  const [cancelling, setCancelling] = useState<{ so?: SellerOrderView } | null>(null);
  const [returning, setReturning] = useState<OrderItemView | null>(null);
  useEffect(() => {
    if (o) document.title = `${o.orderNumber} · ThreadKart`;
  }, [o]);

  if (isPending) return <PageLoader />;
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (error || !o) return <div className="mx-auto max-w-3xl p-6"><Alert tone="error">{(error as Error)?.message}</Alert></div>;

  const payNow = async () => {
    try {
      const { payment } = await api<{ payment: import('@threadkart/shared').PaymentSession }>(`/orders/${o.id}/payment`);
      await flow.pay(o.id, o.orderNumber, payment);
    } catch (e) {
      toast.error((e as Error).message);
      void refetch();
    }
  };
  const a = o.shippingAddress;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <Link to="/account/orders" className="text-sm font-semibold text-neel-800 hover:underline">← Your orders</Link>
      {params.get('placed') && o.status !== 'PENDING' && o.status !== 'CANCELLED' && (
        <Alert tone="success" title="Thank you! Your order is confirmed." className="mt-4">We’ve emailed your confirmation. You can follow each seller’s parcel below.</Alert>
      )}
      <header className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">{o.orderNumber}</h1>
          <p className="text-sm text-muted">Placed {fmtDate(o.placedAt)}</p>
        </div>
        <StatusBadge status={o.status} />
      </header>

      {o.canPay && o.reservationExpiresAt && (
        <Alert tone="warning" className="mt-5" title="Payment pending" action={<Button size="sm" onClick={payNow} loading={flow.busy}>Pay {formatINR(o.summary.grandTotal)}</Button>}>
          We’re holding your items for <Countdown until={o.reservationExpiresAt} onExpire={() => void refetch()} />. Complete payment to confirm the order.
        </Alert>
      )}
      {o.status === 'CANCELLED' && (
        <Alert tone="info" className="mt-5" title="This order was cancelled">
          {o.cancelReason === 'PAYMENT_TIMEOUT' ? 'Payment wasn’t completed in time, so the items were released.' : o.cancelReason}
        </Alert>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="space-y-5">
          {o.sellerOrders.map((so) => (
            <Card key={so.id} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-bold tracking-wider text-muted uppercase">Shipment from</p>
                  <p className="font-semibold">{so.seller.name}</p>
                  <p className="text-xs text-muted">{so.seller.location}</p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={so.status} />
                  {so.invoiceNumber && (
                    <Link to={`/account/orders/${o.id}/invoice/${so.id}`} className="flex items-center gap-1 text-sm font-semibold text-neel-800 hover:underline"><FileText className="size-4" /> Invoice</Link>
                  )}
                </div>
              </div>
              {so.deliveryEstimate && (
                <div className="mt-4 flex items-center gap-3 rounded-lg bg-leaf-50 px-4 py-3 text-sm">
                  <Truck className="size-5 shrink-0 text-leaf-700" />
                  <p>
                    <span className="font-semibold text-leaf-700">
                      {so.deliveryEstimate.earliest === so.deliveryEstimate.latest ? 'Expected on ' : 'Arriving '}
                      {formatDeliveryWindow(so.deliveryEstimate.earliest, so.deliveryEstimate.latest)}
                    </span>
                    <span className="text-muted"> · {so.shipment?.estimatedDelivery ? 'date from the courier' : `estimated from ${so.seller.location ?? 'the seller'} to your address`}</span>
                  </p>
                </div>
              )}
              <div className="mt-5"><StatusTimeline status={so.status} history={so.history} /></div>
              {so.shipment?.trackingNumber && (
                <p className="mt-4 flex items-center gap-2 text-sm"><Truck className="size-4 text-neel-800" /> {so.shipment.carrier} · {so.shipment.trackingUrl ? <a href={so.shipment.trackingUrl} target="_blank" rel="noreferrer" className="font-semibold text-neel-800 underline">{so.shipment.trackingNumber}</a> : so.shipment.trackingNumber}</p>
              )}
              <ul className="mt-4 divide-y divide-line">
                {so.items.map((it) => (
                  <li key={it.id} className="flex gap-3 py-3">
                    {it.image && <img src={it.image} alt="" className="size-16 rounded-lg object-cover" />}
                    <div className="min-w-0 flex-1">
                      {it.productId && it.productSlug ? <Link to={productPath({ id: it.productId, slug: it.productSlug })} className="font-semibold hover:text-neel-800">{it.productName}</Link> : <p className="font-semibold">{it.productName}</p>}
                      <p className="text-sm text-muted">{it.variantLabel} · {it.isSwatch ? 'Swatch' : formatQty(it.quantity, it.priceUnit)} × {formatINR(it.unitPrice)}</p>
                      <div className="mt-1 flex flex-wrap gap-3 text-sm">
                        {it.canReview && it.productId && it.productSlug && <Link to={`${productPath({ id: it.productId, slug: it.productSlug })}#reviews`} className="flex items-center gap-1 font-semibold text-neel-800 hover:underline"><Star className="size-4" /> Write a review</Link>}
                        {it.canReturn && <button onClick={() => setReturning(it)} className="flex items-center gap-1 font-semibold text-neel-800 hover:underline"><RotateCcw className="size-4" /> Return</button>}
                      </div>
                    </div>
                    <p className="font-semibold tabular-nums">{formatINR(it.lineTotal)}</p>
                  </li>
                ))}
              </ul>
              {so.canCancel && <Button variant="danger" size="sm" className="mt-2" onClick={() => setCancelling({ so })}>Cancel {o.sellerOrders.length > 1 ? 'these items' : 'order'}</Button>}
            </Card>
          ))}
          {o.returns.length > 0 && (
            <Card className="p-5">
              <h2 className="font-sans font-bold">Returns</h2>
              <ul className="mt-2 space-y-1 text-sm">{o.returns.map((r) => <li key={r.id}>{r.quantity} · {r.reason} · <span className="font-semibold">{r.status.toLowerCase()}</span></li>)}</ul>
            </Card>
          )}
        </div>
        <aside className="space-y-4">
          <Card className="p-5">
            <h2 className="font-sans font-bold">Payment</h2>
            <div className="mt-3"><SummaryRows s={o.summary} coupon={o.coupon} /></div>
            {o.payment && (
              <p className="mt-3 flex items-center gap-1.5 text-sm">
                {o.payment.status === 'CAPTURED' ? <CheckCircle2 className="size-4 text-leaf-600" /> : <Clock className="size-4 text-haldi-700" />}
                {o.payment.status === 'CAPTURED' ? `Paid${o.payment.method ? ` by ${o.payment.method.toUpperCase()}` : ''}` : o.payment.status.replace('_', ' ').toLowerCase()}
                {o.payment.provider === 'MOCK' && <span className="text-xs text-muted">(test gateway)</span>}
              </p>
            )}
            {o.refunds.map((r, i) => <p key={i} className="mt-1 text-sm text-leaf-700">Refund {formatINR(r.amount)} · {r.status.toLowerCase()}</p>)}
          </Card>
          <Card className="p-5 text-sm">
            <h2 className="font-sans font-bold">Delivery address</h2>
            <p className="mt-2 font-semibold">{a.recipientName}</p>
            <p className="text-muted">{a.line1}{a.line2 ? `, ${a.line2}` : ''}<br />{a.city}, {a.state} {a.postalCode}<br />{a.phone}</p>
          </Card>
          {o.status === 'PENDING' && <Button variant="ghost" className="w-full" onClick={() => setCancelling({})}>Cancel order</Button>}
          {o.confirmedAt && <IssuesCard order={o} />}
        </aside>
      </div>
      {cancelling && <CancelDialog order={o} sellerOrder={cancelling.so} onClose={() => setCancelling(null)} />}
      {returning && <ReturnDialog order={o} item={returning} onClose={() => setReturning(null)} />}
      {flow.element}
    </div>
  );
}

/** Printable GST tax invoice for one seller's part of an order (each seller invoices separately). */
export function InvoicePage() {
  const { id, sellerOrderId } = useParams();
  const { data: o, isPending } = useOrder(id);
  if (isPending) return <PageLoader />;
  const so = o?.sellerOrders.find((s) => s.id === sellerOrderId);
  if (!o || !so || !so.invoiceNumber) return <EmptyState icon={<FileText className="size-6" />} title="Invoice not available">Invoices are issued once payment is confirmed.</EmptyState>;
  const a = o.shippingAddress;
  const taxable = so.items.reduce((s, i) => s + i.lineSubtotal, 0);
  return (
    <div className="mx-auto max-w-3xl bg-white p-8 text-sm text-ink print:p-0">
      <div className="mb-6 flex justify-end gap-2 print:hidden">
        <ButtonLink to={`/account/orders/${o.id}`} variant="ghost" size="sm">Back to order</ButtonLink>
        <Button size="sm" icon={<Printer className="size-4" />} onClick={() => window.print()}>Print / Save as PDF</Button>
      </div>
      <header className="flex items-start justify-between border-b-4 border-madder-600 pb-4">
        <div>
          <Logo />
          <p className="mt-1 text-xs text-muted">Marketplace facilitator</p>
        </div>
        <div className="text-right">
          <h1 className="font-sans text-xl font-bold">Tax Invoice</h1>
          <p>{so.invoiceNumber}</p>
          <p className="text-muted">Date: {fmtDate(so.invoicedAt ?? o.placedAt)}</p>
          <p className="text-muted">Order: {o.orderNumber}</p>
        </div>
      </header>
      <section className="mt-5 grid grid-cols-2 gap-6">
        <div>
          <p className="text-xs font-bold text-muted uppercase">Sold by</p>
          <p className="font-semibold">{so.seller.name}</p>
          <p>{so.seller.location}</p>
          <p>GSTIN: {so.seller.gstin ?? 'Not provided (sample seller)'}</p>
        </div>
        <div>
          <p className="text-xs font-bold text-muted uppercase">Ship to</p>
          <p className="font-semibold">{a.recipientName}</p>
          <p>{a.line1}{a.line2 ? `, ${a.line2}` : ''}, {a.city}, {a.state} {a.postalCode}</p>
          <p>Place of supply: {a.state}</p>
        </div>
      </section>
      <table className="mt-6 w-full border-collapse text-left">
        <thead>
          <tr className="border-y border-line bg-cream text-xs">
            <th className="p-2">Item</th><th className="p-2 text-right">Qty</th><th className="p-2 text-right">Rate (incl. GST)</th><th className="p-2 text-right">Taxable value</th><th className="p-2 text-right">GST</th><th className="p-2 text-right">Total</th>
          </tr>
        </thead>
        <tbody>
          {so.items.map((i) => (
            <tr key={i.id} className="border-b border-line align-top">
              <td className="p-2"><p className="font-semibold">{i.productName}</p><p className="text-xs text-muted">{i.variantLabel} · {i.sku}</p></td>
              <td className="p-2 text-right">{i.isSwatch ? 1 : formatQty(i.quantity, i.priceUnit)}</td>
              <td className="p-2 text-right">{formatINR(i.unitPrice)}</td>
              <td className="p-2 text-right">{formatINR(i.lineSubtotal)}</td>
              <td className="p-2 text-right">{formatINR(i.lineTax)}<br /><span className="text-xs text-muted">{i.taxRate}%</span></td>
              <td className="p-2 text-right font-semibold">{formatINR(i.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="mt-4 ml-auto w-72 space-y-1">
        <div className="flex justify-between"><dt>Taxable value</dt><dd>{formatINR(Math.round(taxable * 100) / 100)}</dd></div>
        <div className="flex justify-between"><dt>GST</dt><dd>{formatINR(so.taxTotal)}</dd></div>
        <div className="flex justify-between"><dt>Shipping</dt><dd>{formatINR(so.shipping)}</dd></div>
        {so.discount > 0 && <div className="flex justify-between"><dt>Discount</dt><dd>−{formatINR(so.discount)}</dd></div>}
        <div className="flex justify-between border-t border-line pt-1 text-base font-bold"><dt>Total</dt><dd>{formatINR(so.total)}</dd></div>
      </dl>
      <p className="mt-8 text-xs text-muted">
        GST is shown as included in the listed price. Intra-state supplies split GST equally into CGST and SGST; inter-state supplies attract IGST. This is a demonstration invoice from a student portfolio project and is not a valid tax document.
      </p>
    </div>
  );
}

interface DisputeView { id: string; subject: string; description: string; status: 'OPEN' | 'IN_REVIEW' | 'RESOLVED' | 'CLOSED'; resolution: string | null; createdAt: string }
const DISPUTE_LABEL = { OPEN: ['Open', 'haldi'], IN_REVIEW: ['In review', 'neel'], RESOLVED: ['Resolved', 'leaf'], CLOSED: ['Closed', 'neutral'] } as const;

/** Escalate to ThreadKart support (one open issue per order). */
function IssuesCard({ order }: { order: OrderDetail }) {
  const qc = useQueryClient();
  const key = ['order-disputes', order.id];
  const { data } = useQuery({ queryKey: key, queryFn: () => api<{ items: DisputeView[] }>(`/orders/${order.id}/disputes`).then((r) => r.items) });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ sellerOrderId: order.sellerOrders.length === 1 ? order.sellerOrders[0]!.id : '', subject: '', description: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hasOpen = data?.some((d) => d.status === 'OPEN' || d.status === 'IN_REVIEW');
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api(`/orders/${order.id}/disputes`, { method: 'POST', body: { ...f, sellerOrderId: f.sellerOrderId || undefined } });
      await qc.invalidateQueries({ queryKey: key });
      toast.success('Thanks. Our support team will look into it and reply here.');
      setOpen(false);
    } catch (e) {
      setErr(e instanceof ApiError && e.details.length ? e.details.map((d) => d.message).join(' ') : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-5 text-sm">
      <h2 className="flex items-center gap-2 font-sans font-bold"><LifeBuoy className="size-4" /> Need help?</h2>
      {data?.map((d) => (
        <div key={d.id} className="mt-3 rounded-lg border border-line p-3">
          <p className="font-semibold">{d.subject} <Badge tone={DISPUTE_LABEL[d.status][1]}>{DISPUTE_LABEL[d.status][0]}</Badge></p>
          {d.resolution && <p className="mt-1 text-muted">{d.resolution}</p>}
        </div>
      ))}
      {!hasOpen && <><p className="mt-2 text-muted">Wrong item, damage, or a seller not responding? Raise an issue with ThreadKart.</p><Button size="sm" variant="secondary" className="mt-3" onClick={() => setOpen(true)}>Report a problem</Button></>}
      {open && (
        <Dialog open onClose={() => setOpen(false)} title="Report a problem">
          <div className="space-y-4">
            {order.sellerOrders.length > 1 && (
              <SelectField label="Which shipment?" value={f.sellerOrderId} onChange={(e) => setF({ ...f, sellerOrderId: e.target.value })}>
                <option value="">The whole order</option>
                {order.sellerOrders.map((so) => <option key={so.id} value={so.id}>{so.seller.name}</option>)}
              </SelectField>
            )}
            <TextField label="Subject" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} maxLength={160} placeholder="e.g. Parcel arrived damaged" />
            <label className="block space-y-1.5">
              <span className="font-semibold">What happened?</span>
              <textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} rows={4} maxLength={3000} className="block w-full rounded-lg border border-line px-3 py-2 focus:border-neel-400 focus:ring-3 focus:ring-neel-100 focus:outline-none" />
            </label>
            <p className="text-xs text-muted">For a simple return, use the Return button on the item instead. It’s faster.</p>
            {err && <p role="alert" className="text-madder-700">{err}</p>}
            <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button onClick={submit} loading={busy}>Send</Button></div>
          </div>
        </Dialog>
      )}
    </Card>
  );
}
