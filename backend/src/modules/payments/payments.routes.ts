/**
 * Payment endpoints.
 *
 *  POST /payments/verify     browser callback after Razorpay Checkout succeeds
 *  POST /payments/failed     browser reports a failed attempt (order stays payable until expiry)
 *  POST /payments/webhook    Razorpay -> server (raw body, HMAC-verified, idempotent by event id)
 *  POST /payments/mock/checkout   local simulated gateway (only when PAYMENT_PROVIDER=mock)
 *
 * Trust model: the browser is never trusted. /verify checks the HMAC signature against the
 * gateway order id WE stored, then asks the gateway for the payment's real status and amount.
 * Only a CAPTURED payment confirms an order. Authorized-but-not-captured waits for the webhook.
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { paymentFailedSchema, verifyPaymentSchema, type VerifyPaymentInput } from '@threadkart/shared';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { pool } from '../../db/pool.js';
import { writeAudit } from '../../lib/audit.js';
import { AppError, errors } from '../../lib/errors.js';
import { authenticate, requireAuth, requireRole } from '../../middleware/auth.js';
import { createLimiter } from '../../middleware/rateLimit.js';
import { validateBody } from '../../middleware/validate.js';
import { confirmPayment, recordPaymentFailure } from '../orders/orders.service.js';
import { getPaymentProvider, MockProvider } from './provider.js';

async function processGatewayPayment(paymentId: string, expectedOrderId: string) {
  const provider = getPaymentProvider();
  const p = await provider.fetchPayment(paymentId);
  if (p.orderId !== expectedOrderId) throw new AppError(400, 'PAYMENT_INVALID', 'Payment does not belong to this order.');
  if (p.status === 'captured') {
    return confirmPayment({ providerOrderId: expectedOrderId, providerPaymentId: p.id, method: p.method, amountPaise: p.amountPaise });
  }
  if (p.status === 'authorized') {
    await pool.query(`UPDATE payments SET status = 'AUTHORIZED', provider_payment_id = $2, method = $3 WHERE provider_order_id = $1 AND status IN ('CREATED','FAILED')`, [expectedOrderId, p.id, p.method]);
    return null; // capture will arrive via webhook
  }
  await recordPaymentFailure(expectedOrderId, `Gateway reports status ${p.status}`, p.id);
  throw new AppError(402, 'PAYMENT_INVALID', 'The payment was not completed.');
}

/** Webhook handler: mounted BEFORE express.json() because the signature covers the raw bytes. */
export function paymentWebhookRouter(): Router {
  const r = Router();
  r.post('/payments/webhook', express.raw({ type: '*/*', limit: '256kb' }), async (req, res) => {
    const provider = getPaymentProvider();
    const raw: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    const signature = req.get('x-razorpay-signature');
    if (!provider.verifyWebhookSignature(raw, signature)) {
      req.log.warn({ ip: req.ip }, 'webhook with invalid signature rejected');
      throw new AppError(400, 'PAYMENT_INVALID', 'Invalid webhook signature');
    }
    let payload: { event?: string; payload?: { payment?: { entity?: { id: string; order_id: string; amount: number; method?: string; error_description?: string } } } };
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'Malformed webhook body');
    }
    const eventId = req.get('x-razorpay-event-id') ?? `${payload.event}:${payload.payload?.payment?.entity?.id ?? 'unknown'}`;
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO payment_webhook_events (provider, event_id, event_type, payload, signature_valid)
       VALUES ($1, $2, $3, $4, true) ON CONFLICT (provider, event_id) DO NOTHING RETURNING id`,
      [provider.name, eventId.slice(0, 100), String(payload.event ?? 'unknown').slice(0, 60), raw.toString('utf8')],
    );
    if (!rows[0]) {
      res.json({ status: 'duplicate' }); // already processed: acknowledge so the gateway stops retrying
      return;
    }
    const entity = payload.payload?.payment?.entity;
    try {
      if (entity && (payload.event === 'payment.captured' || payload.event === 'order.paid')) {
        await confirmPayment({ providerOrderId: entity.order_id, providerPaymentId: entity.id, method: entity.method ?? null, amountPaise: Number(entity.amount) });
      } else if (entity && payload.event === 'payment.failed') {
        await recordPaymentFailure(entity.order_id, entity.error_description, entity.id);
      }
      await pool.query('UPDATE payment_webhook_events SET processed_at = now() WHERE id = $1', [rows[0].id]);
      res.json({ status: 'ok' });
    } catch (err) {
      // Record and return 5xx so the gateway retries; remove the dedupe row so the retry is processed.
      logger.error({ err, eventId }, 'webhook processing failed');
      await pool.query('DELETE FROM payment_webhook_events WHERE id = $1', [rows[0].id]);
      throw err;
    }
  });
  return r;
}

export function paymentsRouter(): Router {
  const r = Router();
  const limiter = createLimiter({ windowMs: 60_000, limit: 30, keyPrefix: 'payments', key: 'user' });
  r.use(['/payments/verify', '/payments/failed', '/payments/mock'], authenticate, requireRole('CUSTOMER'), limiter);

  r.post('/payments/verify', validateBody(verifyPaymentSchema), async (req, res) => {
    const { userId } = requireAuth(req);
    const body = req.body as VerifyPaymentInput;
    const { rows } = await pool.query<{ provider_order_id: string }>(
      `SELECT p.provider_order_id FROM payments p JOIN orders o ON o.id = p.order_id
        WHERE o.id = $1 AND o.user_id = $2 ORDER BY p.created_at DESC LIMIT 1`,
      [body.orderId, userId],
    );
    const stored = rows[0];
    if (!stored) throw errors.notFound('Order not found');
    const provider = getPaymentProvider();
    // Verify against OUR stored gateway order id, not the one the browser sent.
    if (stored.provider_order_id !== body.razorpayOrderId || !provider.verifyPaymentSignature(stored.provider_order_id, body.razorpayPaymentId, body.razorpaySignature)) {
      await writeAudit(pool, { actorUserId: userId, actorRole: 'CUSTOMER', action: 'PAYMENT_SIGNATURE_INVALID', entityType: 'order', entityId: body.orderId, ip: req.ip, userAgent: req.get('user-agent') });
      throw new AppError(400, 'PAYMENT_INVALID', 'We could not verify this payment. If money was deducted, it will be refunded automatically.');
    }
    const result = await processGatewayPayment(body.razorpayPaymentId, stored.provider_order_id);
    res.json(result ? { status: result.outcome, orderId: result.orderId } : { status: 'AWAITING_CAPTURE', orderId: body.orderId });
  });

  r.post('/payments/failed', validateBody(paymentFailedSchema), async (req, res) => {
    const { userId } = requireAuth(req);
    const { rows } = await pool.query<{ provider_order_id: string }>(
      `SELECT p.provider_order_id FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.id = $1 AND o.user_id = $2 ORDER BY p.created_at DESC LIMIT 1`,
      [req.body.orderId, userId],
    );
    if (!rows[0]) throw errors.notFound('Order not found');
    await recordPaymentFailure(rows[0].provider_order_id, req.body.reason, req.body.razorpayPaymentId);
    res.json({ status: 'RECORDED' });
  });

  /** Local simulated checkout popup. Refused unless the mock provider is active (never in production). */
  r.post('/payments/mock/checkout', validateBody(z.object({ orderId: z.uuid(), outcome: z.enum(['success', 'failure']), method: z.enum(['upi', 'card', 'netbanking']).default('upi') })), async (req, res) => {
    const provider = getPaymentProvider();
    if (!(provider instanceof MockProvider) || env.isProd) throw errors.notFound();
    const { rows } = await pool.query<{ provider_order_id: string }>(
      `SELECT p.provider_order_id FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.id = $1 AND o.user_id = $2 ORDER BY p.created_at DESC LIMIT 1`,
      [req.body.orderId, requireAuth(req).userId],
    );
    if (!rows[0]) throw errors.notFound('Order not found');
    res.json(provider.simulateCheckout(rows[0].provider_order_id, req.body.outcome, req.body.method));
  });

  return r;
}
