import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import type { PaymentSession } from '@threadkart/shared';
import { toast } from '../../components/ui/Toaster';
import { MockGatewayDialog } from './components/Bits';
import { mockCheckout, openRazorpay, reportFailure, verifyPayment, type GatewayResult } from './payment';

interface Pending {
  orderId: string;
  orderNumber: string;
  session: PaymentSession;
  resolve: (r: GatewayResult) => void;
}

/**
 * Runs: gateway popup -> server verification -> navigate to the order page.
 * Returns `pay` and the element that renders the test gateway when the mock provider is active.
 */
export function usePayFlow() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [mock, setMock] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const pendingRef = useRef<Pending | null>(null);

  const gateway = (orderId: string, orderNumber: string, session: PaymentSession) =>
    session.provider === 'RAZORPAY'
      ? openRazorpay(session, orderNumber)
      : new Promise<GatewayResult>((resolve) => {
          const p = { orderId, orderNumber, session, resolve };
          pendingRef.current = p;
          setMock(p);
        });

  async function pay(orderId: string, orderNumber: string, session: PaymentSession): Promise<boolean> {
    setBusy(true);
    try {
      const result = await gateway(orderId, orderNumber, session);
      if (!result.ok) {
        if (!result.dismissed) {
          await reportFailure(orderId, result.reason, result.paymentId);
          toast.error(`Payment failed: ${result.reason}. Your items are held, so you can try again.`);
        }
        void qc.invalidateQueries({ queryKey: ['order', orderId] });
        navigate(`/account/orders/${orderId}`, { replace: true });
        return false;
      }
      const v = await verifyPayment(orderId, result.data);
      void qc.invalidateQueries({ queryKey: ['cart'] });
      void qc.invalidateQueries({ queryKey: ['order', orderId] });
      void qc.invalidateQueries({ queryKey: ['orders'] });
      void qc.invalidateQueries({ queryKey: ['notifications'] });
      if (v.status === 'AWAITING_CAPTURE') toast.info('Payment authorised. We’ll confirm your order as soon as the bank completes it.');
      else toast.success(`Order ${orderNumber} confirmed. Thank you!`);
      navigate(`/account/orders/${orderId}?placed=1`, { replace: true });
      return true;
    } catch (err) {
      toast.error((err as Error).message);
      navigate(`/account/orders/${orderId}`, { replace: true });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const element = mock ? (
    <MockGatewayDialog
      open
      amount={mock.session.amountPaise / 100}
      orderNumber={mock.orderNumber}
      onResult={async (outcome, method) => {
        const p = pendingRef.current!;
        setMock(null);
        if (outcome === 'dismissed') return p.resolve({ ok: false, reason: 'Payment window closed', dismissed: true });
        try {
          p.resolve(await mockCheckout(p.orderId, outcome, method));
        } catch (err) {
          p.resolve({ ok: false, reason: (err as Error).message });
        }
      }}
    />
  ) : null;

  return { pay, busy, element };
}
