import type { RequestHandler } from 'express';
import { pool, type Queryable } from '../../db/pool.js';
import { AppError, errors } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/auth.js';

export interface SellerContext {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  slug: string;
  businessName: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      seller?: SellerContext;
    }
  }
}

/**
 * Resolves the seller for the signed-in user. EVERY seller query is scoped with this id,
 * which comes from the token, never from the request body or URL, so one seller can't
 * read or change another seller's data.
 */
export const loadSeller: RequestHandler = async (req, _res, next) => {
  const { rows } = await pool.query<SellerContext>(
    `SELECT id, status, slug, business_name AS "businessName" FROM sellers WHERE user_id = $1`,
    [requireAuth(req).userId],
  );
  if (!rows[0]) throw errors.forbidden('No seller profile for this account');
  req.seller = rows[0];
  next();
};

export function seller(req: Express.Request): SellerContext {
  if (!req.seller) throw errors.forbidden();
  return req.seller;
}

/** Suspended sellers can sign in and read, but cannot change listings or process orders. */
export const requireActiveSeller: RequestHandler = (req, _res, next) => {
  if (seller(req).status === 'SUSPENDED') throw new AppError(403, 'FORBIDDEN', 'Your seller account is suspended. Contact support.');
  next();
};

/** Notifies every active admin (small set) inside the caller's transaction. */
export async function notifyAdmins(db: Queryable, n: { type: string; title: string; body?: string; link?: string }) {
  await db.query(
    `INSERT INTO notifications (user_id, type, title, body, link)
     SELECT id, $1, $2, $3, $4 FROM users WHERE role = 'ADMIN' AND status = 'ACTIVE'`,
    [n.type, n.title, n.body ?? null, n.link ?? null],
  );
}
