/**
 * Payment provider abstraction.
 *
 *  RazorpayProvider : real Razorpay API (use TEST keys in development).
 *  MockProvider     : local stand-in for development/CI without network access. It uses
 *                     the SAME signature scheme as Razorpay, so the verification code
 *                     path exercised in tests is the production one:
 *                       payment signature = HMAC_SHA256(order_id + "|" + payment_id, key_secret)
 *                       webhook signature = HMAC_SHA256(raw_body, webhook_secret)
 */
import Razorpay from 'razorpay';
import { env } from '../../config/env.js';
import { hmacHex, randomToken, safeEqual } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';

export type GatewayPaymentStatus = 'created' | 'authorized' | 'captured' | 'failed' | 'refunded';

export interface GatewayPayment {
  id: string;
  orderId: string;
  status: GatewayPaymentStatus;
  amountPaise: number;
  method: string | null;
}

export interface PaymentProvider {
  readonly name: 'RAZORPAY' | 'MOCK';
  readonly publicKey: string;
  createOrder(input: { amountPaise: number; receipt: string; notes: Record<string, string> }): Promise<{ id: string }>;
  fetchPayment(paymentId: string): Promise<GatewayPayment>;
  refund(paymentId: string, amountPaise: number, notes: Record<string, string>): Promise<{ id: string; status: 'processed' | 'pending' | 'failed' }>;
  verifyPaymentSignature(orderId: string, paymentId: string, signature: string): boolean;
  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined): boolean;
}

function signPayment(secret: string, orderId: string, paymentId: string) {
  return hmacHex(secret, `${orderId}|${paymentId}`);
}

class RazorpayProvider implements PaymentProvider {
  readonly name = 'RAZORPAY' as const;
  readonly publicKey: string;
  private client: Razorpay;
  constructor(
    keyId: string,
    private readonly keySecret: string,
    private readonly webhookSecret: string,
  ) {
    this.publicKey = keyId;
    this.client = new Razorpay({ key_id: keyId, key_secret: keySecret });
  }

  async createOrder(input: { amountPaise: number; receipt: string; notes: Record<string, string> }) {
    try {
      const o = await this.client.orders.create({ amount: input.amountPaise, currency: 'INR', receipt: input.receipt, notes: input.notes });
      return { id: o.id };
    } catch (err) {
      throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'The payment service is unavailable. Please try again in a moment.', undefined, { cause: err });
    }
  }

  async fetchPayment(paymentId: string): Promise<GatewayPayment> {
    const p = await this.client.payments.fetch(paymentId);
    return { id: p.id, orderId: String(p.order_id), status: p.status as GatewayPaymentStatus, amountPaise: Number(p.amount), method: p.method ?? null };
  }

  async refund(paymentId: string, amountPaise: number, notes: Record<string, string>) {
    const r = await this.client.payments.refund(paymentId, { amount: amountPaise, notes });
    return { id: r.id, status: (r.status === 'processed' ? 'processed' : r.status === 'failed' ? 'failed' : 'pending') as 'processed' | 'pending' | 'failed' };
  }

  verifyPaymentSignature(orderId: string, paymentId: string, signature: string) {
    return safeEqual(signPayment(this.keySecret, orderId, paymentId), signature);
  }

  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined) {
    return Boolean(signature) && safeEqual(hmacHex(this.webhookSecret, rawBody.toString()), signature!);
  }
}

/** In-memory simulated gateway. Never available in production (env validation refuses it). */
export class MockProvider implements PaymentProvider {
  readonly name = 'MOCK' as const;
  readonly publicKey = 'rzp_mock_local';
  static readonly KEY_SECRET = 'mock_key_secret_local_development_only';
  static readonly WEBHOOK_SECRET = 'mock_webhook_secret_local_development_only';
  private orders = new Map<string, { amountPaise: number }>();
  private payments = new Map<string, GatewayPayment>();
  private refunds = new Set<string>();

  async createOrder(input: { amountPaise: number }) {
    const id = `order_mock_${randomToken(10).replace(/[^A-Za-z0-9]/g, '')}`;
    this.orders.set(id, { amountPaise: input.amountPaise });
    return { id };
  }

  /** What the Razorpay Checkout popup does in real life: create a payment and hand back a signed result. */
  simulateCheckout(orderId: string, outcome: 'success' | 'failure', method = 'upi') {
    const order = this.orders.get(orderId);
    if (!order) throw new AppError(404, 'NOT_FOUND', 'Unknown gateway order');
    const id = `pay_mock_${randomToken(10).replace(/[^A-Za-z0-9]/g, '')}`;
    this.payments.set(id, { id, orderId, status: outcome === 'success' ? 'captured' : 'failed', amountPaise: order.amountPaise, method });
    return outcome === 'success'
      ? { razorpay_order_id: orderId, razorpay_payment_id: id, razorpay_signature: signPayment(MockProvider.KEY_SECRET, orderId, id) }
      : { error: { code: 'BAD_REQUEST_ERROR', description: 'Payment failed (simulated)', reason: 'payment_failed', metadata: { order_id: orderId, payment_id: id } } };
  }

  /** Test helper: leave a payment authorized but not captured. */
  setPaymentStatus(paymentId: string, status: GatewayPaymentStatus) {
    const p = this.payments.get(paymentId);
    if (p) p.status = status;
  }

  async fetchPayment(paymentId: string) {
    const p = this.payments.get(paymentId);
    if (!p) throw new AppError(404, 'NOT_FOUND', 'Unknown payment');
    return { ...p };
  }

  async refund(paymentId: string, _amountPaise: number) {
    const id = `rfnd_mock_${randomToken(8).replace(/[^A-Za-z0-9]/g, '')}`;
    this.refunds.add(id);
    const p = this.payments.get(paymentId);
    if (p) p.status = 'refunded';
    return { id, status: 'processed' as const };
  }

  verifyPaymentSignature(orderId: string, paymentId: string, signature: string) {
    return safeEqual(signPayment(MockProvider.KEY_SECRET, orderId, paymentId), signature);
  }

  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined) {
    return Boolean(signature) && safeEqual(hmacHex(MockProvider.WEBHOOK_SECRET, rawBody.toString()), signature!);
  }
}

let provider: PaymentProvider | null = null;
export function getPaymentProvider(): PaymentProvider {
  provider ??=
    env.paymentProvider === 'razorpay'
      ? new RazorpayProvider(env.RAZORPAY_KEY_ID!, env.RAZORPAY_KEY_SECRET!, env.RAZORPAY_WEBHOOK_SECRET!)
      : new MockProvider();
  return provider;
}
