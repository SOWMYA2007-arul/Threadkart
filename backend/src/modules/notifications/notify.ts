import type { Queryable } from '../../db/pool.js';

export interface NewNotification {
  userId: string;
  type: string; // ORDER_CONFIRMED, NEW_ORDER, LOW_STOCK, ORDER_CANCELLED, REFUND_INITIATED, RETURN_REQUESTED ...
  title: string;
  body?: string;
  link?: string;
  data?: Record<string, unknown>;
}

/** In-app notification. Written inside the caller's transaction so it exists only if the change committed. */
export async function notify(db: Queryable, n: NewNotification): Promise<void> {
  await db.query(
    `INSERT INTO notifications (user_id, type, title, body, link, data) VALUES ($1, $2, $3, $4, $5, $6)`,
    [n.userId, n.type, n.title, n.body ?? null, n.link ?? null, JSON.stringify(n.data ?? {})],
  );
}

/** Notifies the user account behind a seller. */
export async function notifySeller(db: Queryable, sellerId: string, n: Omit<NewNotification, 'userId'>): Promise<void> {
  await db.query(
    `INSERT INTO notifications (user_id, type, title, body, link, data)
     SELECT user_id, $2, $3, $4, $5, $6 FROM sellers WHERE id = $1`,
    [sellerId, n.type, n.title, n.body ?? null, n.link ?? null, JSON.stringify(n.data ?? {})],
  );
}
