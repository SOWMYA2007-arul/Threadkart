import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';

/**
 * In-memory rate limiting. The production compose file runs exactly one backend instance, so
 * counts are correct. Before running more than one replica, switch to a shared store (Redis or Postgres).
 */
/**
 * key 'ip'  : anonymous endpoints (login, register, events).
 * key 'user': signed-in endpoints (checkout, payments). Per-user limits avoid blocking
 *             everyone behind a shared IP (college Wi-Fi, office NAT). Must run after `authenticate`.
 */
export function createLimiter(opts: { windowMs: number; limit: number; keyPrefix: string; key?: 'ip' | 'user' }): RequestHandler {
  return rateLimit({
    windowMs: opts.windowMs,
    limit: opts.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    identifier: opts.keyPrefix,
    keyGenerator: (req) => (opts.key === 'user' && req.auth ? `u:${req.auth.userId}` : ipKeyGenerator(req.ip ?? '')),
    handler: (_req, _res, next) => {
      next(new AppError(429, 'RATE_LIMITED', 'Too many attempts. Please wait a few minutes and try again.'));
    },
  });
}
