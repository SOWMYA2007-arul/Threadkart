import type { RequestHandler } from 'express';
import { CSRF_COOKIE, CSRF_HEADER } from '@threadkart/shared';
import { env } from '../config/env.js';
import { safeEqual } from '../lib/crypto.js';
import { errors } from '../lib/errors.js';

/**
 * CSRF protection for the only endpoints that authenticate with a cookie
 * (/auth/refresh and /auth/logout). Three layers:
 *   1. The refresh cookie is SameSite=Strict and scoped to /api/v1/auth.
 *   2. If the browser sends an Origin header, it must be one of our frontend origins.
 *   3. Double-submit token: the X-CSRF-Token header must equal the tk_csrf cookie.
 *      Another site can make the browser *send* our cookies, but it cannot *read*
 *      them, so it cannot copy the value into the header.
 */
export const requireCsrf: RequestHandler = (req, _res, next) => {
  const origin = req.get('origin');
  if (origin && !env.frontendOrigins.includes(origin)) throw errors.csrf();

  const cookie = req.cookies?.[CSRF_COOKIE];
  const header = req.get(CSRF_HEADER);
  if (typeof cookie !== 'string' || !header || !safeEqual(cookie, header)) throw errors.csrf();
  next();
};
