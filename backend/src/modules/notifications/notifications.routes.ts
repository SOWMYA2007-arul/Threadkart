import { Router } from 'express';
import { z } from 'zod';
import type { NotificationView } from '@threadkart/shared';
import { pool } from '../../db/pool.js';
import { authenticate, requireAuth } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';

export function notificationsRouter(): Router {
  const r = Router();
  r.use('/notifications', authenticate);

  r.get('/notifications', async (req, res) => {
    const { userId } = requireAuth(req);
    const [list, unread] = await Promise.all([
      pool.query(`SELECT id, type, title, body, link, read_at, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 30`, [userId]),
      pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL`, [userId]),
    ]);
    const items: NotificationView[] = list.rows.map((n) => ({
      id: n.id, type: n.type, title: n.title, body: n.body, link: n.link,
      readAt: n.read_at ? new Date(n.read_at).toISOString() : null, createdAt: new Date(n.created_at).toISOString(),
    }));
    res.json({ items, unread: unread.rows[0]!.n });
  });

  /** Marks the given ids (or everything, if none given) as read. Only the caller's own notifications. */
  r.post('/notifications/read', validateBody(z.object({ ids: z.array(z.number().int().positive()).max(100).optional() })), async (req, res) => {
    const { userId } = requireAuth(req);
    await pool.query(
      `UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL AND ($2::bigint[] IS NULL OR id = ANY($2))`,
      [userId, req.body.ids ?? null],
    );
    res.status(204).end();
  });

  return r;
}
