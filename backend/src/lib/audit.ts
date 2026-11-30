import type { UserRole } from '@threadkart/shared';
import type { Queryable } from '../db/pool.js';

export interface AuditEntry {
  actorUserId: string | null;
  actorRole: UserRole | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  userAgent?: string | null;
}

/** Appends to the immutable audit log (UPDATE/DELETE are blocked by a DB trigger). */
export async function writeAudit(db: Queryable, e: AuditEntry): Promise<void> {
  await db.query(
    `INSERT INTO audit_logs (actor_user_id, actor_role, action, entity_type, entity_id,
                             before_data, after_data, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::inet, $9)`,
    [
      e.actorUserId,
      e.actorRole,
      e.action,
      e.entityType,
      e.entityId ?? null,
      e.before === undefined ? null : JSON.stringify(e.before),
      e.after === undefined ? null : JSON.stringify(e.after),
      e.ip ?? null,
      e.userAgent ?? null,
    ],
  );
}
