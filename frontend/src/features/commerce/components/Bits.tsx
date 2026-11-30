import { useEffect, useState } from 'react';
import { Check, CreditCard, FlaskConical, Landmark, Smartphone } from 'lucide-react';
import type { MoneySummary, OrderStatus } from '@threadkart/shared';
import { Button } from '../../../components/ui/Button';
import { Dialog } from '../../../components/ui/Dialog';
import { Badge } from '../../../components/ui/Feedback';
import { cn } from '../../../lib/cn';
import { formatINR } from '../../../lib/format';

export function SummaryRows({ s, coupon }: { s: MoneySummary; coupon?: string | null }) {
  return (
    <dl className="space-y-2 text-sm">
      <div className="flex justify-between"><dt className="text-muted">Items (incl. GST)</dt><dd className="tabular-nums">{formatINR(s.itemsTotal)}</dd></div>
      <div className="flex justify-between"><dt className="text-muted">Shipping</dt><dd className="tabular-nums">{s.shipping ? formatINR(s.shipping) : <span className="text-leaf-700">Free</span>}</dd></div>
      {s.discount > 0 && <div className="flex justify-between text-leaf-700"><dt>Discount{coupon ? ` (${coupon})` : ''}</dt><dd className="tabular-nums">−{formatINR(s.discount)}</dd></div>}
      <div className="flex justify-between border-t border-line pt-3 text-base font-bold"><dt>Total</dt><dd className="tabular-nums">{formatINR(s.grandTotal)}</dd></div>
      <p className="text-xs text-muted">Includes {formatINR(s.taxIncluded)} GST</p>
    </dl>
  );
}

const STATUS_TONE: Record<OrderStatus, 'neutral' | 'neel' | 'haldi' | 'leaf' | 'madder'> = {
  PENDING: 'haldi', CONFIRMED: 'neel', PROCESSING: 'neel', SHIPPED: 'neel', DELIVERED: 'leaf',
  CANCELLED: 'madder', RETURN_REQUESTED: 'haldi', RETURNED: 'neutral', REFUNDED: 'neutral',
};
const STATUS_LABEL: Record<OrderStatus, string> = {
  PENDING: 'Awaiting payment', CONFIRMED: 'Confirmed', PROCESSING: 'Being prepared', SHIPPED: 'Shipped', DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled', RETURN_REQUESTED: 'Return requested', RETURNED: 'Returned', REFUNDED: 'Refunded',
};
export const StatusBadge = ({ status }: { status: OrderStatus }) => <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;

const STEPS: OrderStatus[] = ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'];

/** Placed → Confirmed → Prepared → Shipped → Delivered, with timestamps from the status history. */
export function StatusTimeline({ status, history }: { status: OrderStatus; history: { status: OrderStatus; at: string }[] }) {
  if (status === 'CANCELLED' || status === 'PENDING') return null;
  const reached = (s: OrderStatus) => history.find((h) => h.status === s);
  const current = Math.max(...STEPS.map((s, i) => (reached(s) ? i : -1)));
  return (
    <ol className="flex items-start" aria-label="Delivery progress">
      {STEPS.map((s, i) => {
        const done = i <= current;
        const at = reached(s)?.at;
        return (
          <li key={s} className="flex flex-1 flex-col items-center text-center">
            <div className="flex w-full items-center">
              <span className={cn('h-0.5 flex-1', i === 0 ? 'bg-transparent' : done ? 'bg-neel-800' : 'bg-line')} />
              <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full border-2', done ? 'border-neel-800 bg-neel-800 text-cream' : 'border-line bg-white text-muted')}>
                {done ? <Check className="size-4" /> : <span className="text-xs">{i + 1}</span>}
              </span>
              <span className={cn('h-0.5 flex-1', i === STEPS.length - 1 ? 'bg-transparent' : i < current ? 'bg-neel-800' : 'bg-line')} />
            </div>
            <span className={cn('mt-1.5 text-xs font-semibold', done ? 'text-ink' : 'text-muted')}>{STATUS_LABEL[s]}</span>
            {at && <span className="text-[11px] text-muted">{new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>}
          </li>
        );
      })}
    </ol>
  );
}

export function Countdown({ until, onExpire }: { until: string; onExpire?: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, Date.parse(until) - now);
  useEffect(() => {
    if (left === 0) onExpire?.();
  }, [left, onExpire]);
  const m = Math.floor(left / 60_000);
  const s = Math.floor((left % 60_000) / 1000);
  return <span className="font-mono tabular-nums">{m}:{String(s).padStart(2, '0')}</span>;
}

/**
 * Local test gateway (PAYMENT_PROVIDER=mock). Clearly labelled; no real money moves.
 * The server still signs and verifies exactly as it would with Razorpay.
 */
export function MockGatewayDialog({ open, amount, orderNumber, onResult }: { open: boolean; amount: number; orderNumber: string; onResult: (r: 'success' | 'failure' | 'dismissed', method: string) => void }) {
  const [method, setMethod] = useState('upi');
  const methods = [
    ['upi', 'UPI', Smartphone],
    ['card', 'Card', CreditCard],
    ['netbanking', 'Netbanking', Landmark],
  ] as const;
  return (
    <Dialog open={open} onClose={() => onResult('dismissed', method)} title="Test payment">
      <div className="flex items-center gap-2 rounded-lg bg-haldi-50 px-3 py-2 text-sm text-haldi-700">
        <FlaskConical className="size-4 shrink-0" /> Simulated gateway for development. No real money moves.
      </div>
      <p className="mt-4 text-sm text-muted">Order {orderNumber}</p>
      <p className="font-display text-3xl font-semibold">{formatINR(amount)}</p>
      <fieldset className="mt-4 grid grid-cols-3 gap-2">
        <legend className="sr-only">Payment method</legend>
        {methods.map(([value, label, Icon]) => (
          <label key={value} className={cn('flex cursor-pointer flex-col items-center gap-1 rounded-xl border p-3 text-sm font-semibold', method === value ? 'border-neel-800 bg-neel-50' : 'border-line')}>
            <input type="radio" name="method" value={value} checked={method === value} onChange={() => setMethod(value)} className="sr-only" />
            <Icon className="size-5" /> {label}
          </label>
        ))}
      </fieldset>
      <div className="mt-5 flex flex-col gap-2">
        <Button size="lg" onClick={() => onResult('success', method)}>Pay {formatINR(amount)}</Button>
        <Button variant="danger" onClick={() => onResult('failure', method)}>Simulate a failed payment</Button>
      </div>
    </Dialog>
  );
}
