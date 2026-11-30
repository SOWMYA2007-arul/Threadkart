import { Router, type Request, type Response } from 'express';
import {
  forgotPasswordSchema,
  loginSchema,
  registerCustomerSchema,
  registerSellerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
  type AuthResponse,
} from '@threadkart/shared';
import { clearSessionCookies, REFRESH_COOKIE, setSessionCookies } from '../../lib/cookies.js';
import { errors } from '../../lib/errors.js';
import { authenticate, requireAuth } from '../../middleware/auth.js';
import { requireCsrf } from '../../middleware/csrf.js';
import { createLimiter } from '../../middleware/rateLimit.js';
import { validateBody } from '../../middleware/validate.js';
import * as auth from './auth.service.js';
import type { IssuedSession } from './auth.service.js';

const meta = (req: Request): auth.ClientMeta => ({ ip: req.ip, userAgent: req.get('user-agent') });

/** Refresh token goes to the cookie only; it is never included in a JSON body. */
function sendSession(res: Response, status: number, s: IssuedSession) {
  setSessionCookies(res, s.refreshToken);
  const body: AuthResponse = { accessToken: s.accessToken, expiresIn: s.expiresIn, user: s.user };
  res.status(status).json(body);
}

export interface AuthRouterOptions {
  /** max credential attempts per IP per 15 min */
  credentialLimit: number;
}

export function authRouter(opts: AuthRouterOptions): Router {
  const r = Router();
  const credentialLimiter = createLimiter({ windowMs: 15 * 60_000, limit: opts.credentialLimit, keyPrefix: 'auth-cred' });
  const emailLimiter = createLimiter({ windowMs: 60 * 60_000, limit: Math.max(5, Math.floor(opts.credentialLimit / 2)), keyPrefix: 'auth-mail' });

  r.post('/register', credentialLimiter, validateBody(registerCustomerSchema), async (req, res) => {
    sendSession(res, 201, await auth.registerCustomer(req.body, meta(req)));
  });

  r.post('/register/seller', credentialLimiter, validateBody(registerSellerSchema), async (req, res) => {
    sendSession(res, 201, await auth.registerSeller(req.body, meta(req)));
  });

  r.post('/login', credentialLimiter, validateBody(loginSchema), async (req, res) => {
    sendSession(res, 200, await auth.login(req.body.email, req.body.password, meta(req)));
  });

  r.post('/refresh', requireCsrf, async (req, res) => {
    try {
      sendSession(res, 200, await auth.refresh(req.cookies?.[REFRESH_COOKIE], meta(req)));
    } catch (err) {
      clearSessionCookies(res);
      throw err;
    }
  });

  r.post('/logout', requireCsrf, async (req, res) => {
    await auth.logout(req.cookies?.[REFRESH_COOKIE]);
    clearSessionCookies(res);
    res.status(204).end();
  });

  r.post('/forgot-password', emailLimiter, validateBody(forgotPasswordSchema), async (req, res) => {
    await auth.forgotPassword(req.body.email);
    res.status(202).json({ message: 'If an account exists for that email, a reset link is on its way.' });
  });

  r.post('/reset-password', credentialLimiter, validateBody(resetPasswordSchema), async (req, res) => {
    await auth.resetPassword(req.body.token, req.body.password, meta(req));
    clearSessionCookies(res);
    res.json({ message: 'Password updated. Please sign in with your new password.' });
  });

  r.post('/verify-email', validateBody(verifyEmailSchema), async (req, res) => {
    await auth.verifyEmail(req.body.token);
    res.json({ message: 'Email verified.' });
  });

  r.post('/verify-email/resend', authenticate, emailLimiter, async (req, res) => {
    await auth.resendVerification(requireAuth(req).userId);
    res.status(202).json({ message: 'Verification email sent.' });
  });

  // Reject accidental GETs on credential endpoints with a clear error.
  r.get(['/login', '/register'], () => {
    throw errors.notFound('Use POST for this endpoint');
  });

  return r;
}
