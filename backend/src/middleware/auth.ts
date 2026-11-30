import type { RequestHandler } from 'express';
import type { UserRole } from '@threadkart/shared';
import { errors } from '../lib/errors.js';
import { verifyAccessToken, type AccessClaims } from '../lib/jwt.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AccessClaims;
    }
  }
}

/**
 * Requires a valid access token in `Authorization: Bearer <token>`.
 * Access tokens are sent as a header (never a cookie), so these endpoints are not
 * exposed to CSRF.
 */
export const authenticate: RequestHandler = (req, _res, next) => {
  const header = req.get('authorization');
  if (!header?.startsWith('Bearer ')) throw errors.unauthenticated();
  req.auth = verifyAccessToken(header.slice(7).trim());
  next();
};

/** Server-side RBAC. Always use after `authenticate`. */
export const requireRole =
  (...roles: UserRole[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.auth) throw errors.unauthenticated();
    if (!roles.includes(req.auth.role)) throw errors.forbidden();
    next();
  };

/** Narrowing helper for handlers placed behind `authenticate`. */
export function requireAuth(req: Express.Request): AccessClaims {
  if (!req.auth) throw errors.unauthenticated();
  return req.auth;
}
