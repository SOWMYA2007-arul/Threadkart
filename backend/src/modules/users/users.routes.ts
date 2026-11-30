import { Router } from 'express';
import { changePasswordSchema, updateProfileSchema, type UpdateProfileInput } from '@threadkart/shared';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { AppError, errors } from '../../lib/errors.js';
import { hashPassword, verifyPassword } from '../../lib/password.js';
import { authenticate, requireAuth } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { findUserById, loadAuthUser, revokeAllUserSessions } from '../auth/auth.repo.js';

export function usersRouter(): Router {
  const r = Router();
  r.use(authenticate);

  r.get('/me', async (req, res) => {
    const user = await loadAuthUser(pool, requireAuth(req).userId);
    if (!user) throw errors.unauthenticated();
    res.json({ user });
  });

  r.patch('/me', validateBody(updateProfileSchema), async (req, res) => {
    const { userId } = requireAuth(req);
    const body = req.body as UpdateProfileInput;
    await pool.query(
      `UPDATE users SET full_name = COALESCE($2, full_name),
              phone = CASE WHEN $3::boolean THEN NULLIF($4, '') ELSE phone END
        WHERE id = $1`,
      [userId, body.fullName ?? null, body.phone !== undefined, body.phone ?? null],
    );
    res.json({ user: await loadAuthUser(pool, userId) });
  });

  /** Changing the password signs out every OTHER device; the current session stays. */
  r.post('/me/password', validateBody(changePasswordSchema), async (req, res) => {
    const { userId, sessionId } = requireAuth(req);
    const user = await findUserById(pool, userId);
    if (!user) throw errors.unauthenticated();
    if (!(await verifyPassword(user.password_hash, req.body.currentPassword))) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Current password is incorrect', [
        { path: 'currentPassword', message: 'Current password is incorrect' },
      ]);
    }
    const hash = await hashPassword(req.body.newPassword);
    await withTransaction(async (db) => {
      await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, hash]);
      await revokeAllUserSessions(db, userId, 'PASSWORD_CHANGED', sessionId);
    });
    res.json({ message: 'Password changed. Other devices have been signed out.' });
  });

  return r;
}
