/** SQL for users, sessions and one-time tokens. All queries are parameterised. */
import type { AuthUser, SellerStatus, UserRole } from '@threadkart/shared';
import type { Queryable } from '../../db/pool.js';

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: UserRole;
  full_name: string;
  phone: string | null;
  status: 'ACTIVE' | 'SUSPENDED' | 'DELETED';
  email_verified_at: Date | null;
  created_at: Date;
}

export interface SessionRow {
  id: string;
  user_id: string;
  family_id: string;
  expires_at: Date;
  revoked_at: Date | null;
  revoke_reason: string | null;
}

export async function findUserByEmail(db: Queryable, email: string): Promise<UserRow | null> {
  const { rows } = await db.query<UserRow>('SELECT * FROM users WHERE email = $1', [email]);
  return rows[0] ?? null;
}

export async function findUserById(db: Queryable, id: string): Promise<UserRow | null> {
  const { rows } = await db.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
  return rows[0] ?? null;
}

export async function insertUser(
  db: Queryable,
  u: { email: string; passwordHash: string; role: UserRole; fullName: string; phone?: string },
): Promise<UserRow> {
  const { rows } = await db.query<UserRow>(
    `INSERT INTO users (email, password_hash, role, full_name, phone)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [u.email, u.passwordHash, u.role, u.fullName, u.phone ?? null],
  );
  return rows[0]!;
}

/** Public user shape, including seller status for sellers. */
export async function loadAuthUser(db: Queryable, userId: string): Promise<AuthUser | null> {
  const { rows } = await db.query<
    UserRow & { seller_id: string | null; business_name: string | null; seller_status: SellerStatus | null }
  >(
    `SELECT u.*, s.id AS seller_id, s.business_name, s.status AS seller_status
       FROM users u LEFT JOIN sellers s ON s.user_id = u.id
      WHERE u.id = $1`,
    [userId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    email: r.email,
    fullName: r.full_name,
    phone: r.phone,
    role: r.role,
    emailVerified: r.email_verified_at !== null,
    createdAt: r.created_at.toISOString(),
    seller:
      r.seller_id && r.business_name && r.seller_status
        ? { id: r.seller_id, businessName: r.business_name, status: r.seller_status }
        : null,
  };
}

// ---------- sessions ----------

export async function insertSession(
  db: Queryable,
  s: { id: string; userId: string; familyId: string; tokenHash: string; expiresAt: Date; userAgent?: string; ip?: string },
): Promise<void> {
  await db.query(
    `INSERT INTO auth_sessions (id, user_id, family_id, token_hash, expires_at, user_agent, ip_address)
     VALUES ($1, $2, $3, $4, $5, $6, $7::inet)`,
    [s.id, s.userId, s.familyId, s.tokenHash, s.expiresAt, s.userAgent ?? null, s.ip ?? null],
  );
}

/** Locks the row so two concurrent refreshes of the same token cannot both succeed. */
export async function findSessionByHashForUpdate(db: Queryable, tokenHash: string): Promise<SessionRow | null> {
  const { rows } = await db.query<SessionRow>(
    `SELECT id, user_id, family_id, expires_at, revoked_at, revoke_reason
       FROM auth_sessions WHERE token_hash = $1 FOR UPDATE`,
    [tokenHash],
  );
  return rows[0] ?? null;
}

export async function revokeSession(db: Queryable, id: string, reason: string, replacedBy?: string): Promise<void> {
  await db.query(
    `UPDATE auth_sessions
        SET revoked_at = now(), revoke_reason = $2, replaced_by = $3, last_used_at = now()
      WHERE id = $1 AND revoked_at IS NULL`,
    [id, reason, replacedBy ?? null],
  );
}

export async function revokeFamily(db: Queryable, familyId: string, reason: string): Promise<void> {
  await db.query(
    `UPDATE auth_sessions SET revoked_at = now(), revoke_reason = $2
      WHERE family_id = $1 AND revoked_at IS NULL`,
    [familyId, reason],
  );
}

export async function revokeAllUserSessions(
  db: Queryable,
  userId: string,
  reason: string,
  exceptSessionId?: string,
): Promise<void> {
  await db.query(
    `UPDATE auth_sessions SET revoked_at = now(), revoke_reason = $2
      WHERE user_id = $1 AND revoked_at IS NULL AND ($3::uuid IS NULL OR family_id <> (
        SELECT family_id FROM auth_sessions WHERE id = $3))`,
    [userId, reason, exceptSessionId ?? null],
  );
}

// ---------- one-time email tokens ----------

export async function insertEmailToken(
  db: Queryable,
  t: { userId: string; purpose: 'VERIFY_EMAIL' | 'RESET_PASSWORD'; tokenHash: string; expiresAt: Date },
): Promise<void> {
  // Only the newest link of each kind stays valid.
  await db.query(
    `UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`,
    [t.userId, t.purpose],
  );
  await db.query(
    `INSERT INTO email_tokens (user_id, purpose, token_hash, expires_at) VALUES ($1, $2, $3, $4)`,
    [t.userId, t.purpose, t.tokenHash, t.expiresAt],
  );
}

/** Atomically consumes a valid token. Returns the user id, or null if invalid/expired/used. */
export async function consumeEmailToken(
  db: Queryable,
  purpose: 'VERIFY_EMAIL' | 'RESET_PASSWORD',
  tokenHash: string,
): Promise<string | null> {
  const { rows } = await db.query<{ user_id: string }>(
    `UPDATE email_tokens SET used_at = now()
      WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()
      RETURNING user_id`,
    [tokenHash, purpose],
  );
  return rows[0]?.user_id ?? null;
}
