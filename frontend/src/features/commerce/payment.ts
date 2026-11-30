/**
 * Opens the payment popup for a PaymentSession and reports the outcome.
 *  - RAZORPAY: loads Razorpay Standard Checkout (checkout.js) and uses its handler/failed events.
 *  - MOCK:     resolves via the local test-gateway dialog (rendered by MockGatewayDialog).
 * Either way, the result is then verified on the SERVER; the browser's word is never final.
 */
import type { PaymentSession } from '@threadkart/shared';
import { api } from '../../lib/api';

export interface GatewaySuccess {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}
export type GatewayResult = { ok: true; data: GatewaySuccess } | { ok: false; reason: string; paymentId?: string; dismissed?: boolean };

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void; on: (event: string, cb: (resp: { error: { description: string; metadata?: { payment_id?: string } } }) => void) => void };
  }
}

let scriptPromise: Promise<void> | null = null;
function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  scriptPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      scriptPromise = null;
      reject(new Error('Could not load the payment window. Check your connection and try again.'));
    };
    document.body.appendChild(s);
  });
  return scriptPromise;
}

export async function openRazorpay(session: PaymentSession, orderNumber: string): Promise<GatewayResult> {
  await loadRazorpay();
  return new Promise((resolve) => {
    let settled = false;
    const done = (r: GatewayResult) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    const rzp = new window.Razorpay!({
      key: session.keyId,
      amount: session.amountPaise,
      currency: session.currency,
      order_id: session.providerOrderId,
      name: 'ThreadKart',
      description: `Order ${orderNumber}`,
      prefill: { name: session.prefill.name, email: session.prefill.email, contact: session.prefill.contact ?? undefined },
      theme: { color: '#1F2A5A' },
      handler: (resp: GatewaySuccess) => done({ ok: true, data: resp }),
      modal: { ondismiss: () => done({ ok: false, reason: 'Payment window closed', dismissed: true }) },
    });
    rzp.on('payment.failed', (resp) => done({ ok: false, reason: resp.error.description, paymentId: resp.error.metadata?.payment_id }));
    rzp.open();
  });
}

export async function mockCheckout(orderId: string, outcome: 'success' | 'failure', method: string): Promise<GatewayResult> {
  const r = await api<GatewaySuccess | { error: { description: string; metadata: { payment_id: string } } }>('/payments/mock/checkout', { method: 'POST', body: { orderId, outcome, method } });
  if ('error' in r) return { ok: false, reason: r.error.description, paymentId: r.error.metadata.payment_id };
  return { ok: true, data: r };
}

export async function verifyPayment(orderId: string, d: GatewaySuccess) {
  return api<{ status: 'CONFIRMED' | 'ALREADY_CONFIRMED' | 'AWAITING_CAPTURE' | 'LATE_PAYMENT_REFUNDED'; orderId: string }>('/payments/verify', {
    method: 'POST',
    body: { orderId, razorpayOrderId: d.razorpay_order_id, razorpayPaymentId: d.razorpay_payment_id, razorpaySignature: d.razorpay_signature },
  });
}

export async function reportFailure(orderId: string, reason: string, paymentId?: string) {
  await api('/payments/failed', { method: 'POST', body: { orderId, reason, razorpayPaymentId: paymentId } }).catch(() => undefined);
}

/** Stable per-attempt key so double-clicks and retries never create two orders. */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
