/**
 * Authentication business logic.
 *
 * Token model
 *   access token  : JWT, 15 min, kept in browser memory, sent as Authorization header
 *   refresh token : 256-bit random, httpOnly cookie; only its SHA-256 hash is stored
 *
 * Rotation & reuse detection
 *   Each refresh revokes the presented session (reason ROTATED) and issues a new one
 *   in the same family. Presenting an already-ROTATED token means it was copied, so
 *   the entire family is revoked and the user must sign in again.
 */
import { randomUUID } from 'node:crypto';
import type {
  AuthResponse,
  AuthUser,
  RegisterCustomerInput,
  RegisterSellerInput,
} from '@threadkart/shared';
import type pg from 'pg';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { pool, type Queryable } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { writeAudit } from '../../lib/audit.js';
import { randomToken, sha256Hex } from '../../lib/crypto.js';
import { errors } from '../../lib/errors.js';
import { signAccessToken } from '../../lib/jwt.js';
import { actionEmail, sendMail } from '../../lib/mailer.js';
import { getDummyHash, hashPassword, needsRehash, verifyPassword } from '../../lib/password.js';
import * as repo from './auth.repo.js';
import { notifyAdmins } from '../seller/context.js';

const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 30 * 60 * 1000;

export interface ClientMeta {
  ip?: string;
  userAgent?: string;
}

export interface IssuedSession extends AuthResponse {
  refreshToken: string;
}

const isUniqueViolation = (err: unknown, constraint: string) =>
  (err as pg.DatabaseError)?.code === '23505' && (err as pg.DatabaseError).constraint === constraint;

async function createSession(
  db: pg.PoolClient,
  user: { id: string; role: AuthUser['role'] },
  meta: ClientMeta,
  familyId?: string,
): Promise<{ sessionId: string; refreshToken: string; accessToken: string }> {
  const sessionId = randomUUID();
  const refreshToken = randomToken();
  await repo.insertSession(db, {
    id: sessionId,
    userId: user.id,
    familyId: familyId ?? sessionId,
    tokenHash: sha256Hex(refreshToken),
    expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
    userAgent: meta.userAgent?.slice(0, 500),
    ip: meta.ip,
  });
  const accessToken = signAccessToken({ userId: user.id, role: user.role, sessionId });
  return { sessionId, refreshToken, accessToken };
}

async function issue(db: pg.PoolClient, userId: string, meta: ClientMeta, familyId?: string): Promise<IssuedSession> {
  const user = await repo.loadAuthUser(db, userId);
  if (!user) throw errors.unauthenticated();
  const s = await createSession(db, user, meta, familyId);
  return { accessToken: s.accessToken, refreshToken: s.refreshToken, expiresIn: env.JWT_ACCESS_TTL_SECONDS, user };
}

async function sendVerificationEmail(db: pg.PoolClient, userId: string, email: string, name: string) {
  const token = randomToken();
  await repo.insertEmailToken(db, {
    userId,
    purpose: 'VERIFY_EMAIL',
    tokenHash: sha256Hex(token),
    expiresAt: new Date(Date.now() + VERIFY_TTL_MS),
  });
  // Sent after the token row is written; failures are logged, never thrown.
  return () =>
    sendMail(
      actionEmail({
        to: email,
        subject: 'Verify your ThreadKart email',
        greeting: `Hi ${name},`,
        body: 'Welcome to ThreadKart! Please confirm your email address to secure your account.',
        cta: 'Verify email',
        url: `${env.appBaseUrl}/verify-email?token=${token}`,
        footer: 'This link expires in 24 hours. If you did not create an account, you can ignore this email.',
      }),
    );
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 150) || 'seller';

// ---------------------------------------------------------------------------

export async function registerCustomer(input: RegisterCustomerInput, meta: ClientMeta): Promise<IssuedSession> {
  const passwordHash = await hashPassword(input.password);
  let send: (() => Promise<void>) | undefined;
  try {
    const session = await withTransaction(async (db) => {
      const user = await repo.insertUser(db, { ...input, passwordHash, role: 'CUSTOMER' });
      await db.query('INSERT INTO customer_profiles (user_id) VALUES ($1)', [user.id]);
      send = await sendVerificationEmail(db, user.id, user.email, user.full_name);
      return issue(db, user.id, meta);
    });
    await send?.();
    return session;
  } catch (err) {
    if (isUniqueViolation(err, 'users_email_key')) throw errors.emailTaken();
    throw err;
  }
}

export async function registerSeller(input: RegisterSellerInput, meta: ClientMeta): Promise<IssuedSession> {
  const passwordHash = await hashPassword(input.password);
  let send: (() => Promise<void>) | undefined;
  try {
    const session = await withTransaction(async (db) => {
      const user = await repo.insertUser(db, { ...input, passwordHash, role: 'SELLER' });
      const slug = `${slugify(input.businessName)}-${randomToken(4).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
      await db.query(
        `INSERT INTO sellers (user_id, business_name, slug, seller_type, gstin)
         VALUES ($1, $2, $3, $4, $5)`,
        [user.id, input.businessName, slug, input.sellerType, input.gstin ?? null],
      );
      await notifyAdmins(db, { type: 'SELLER_REGISTERED', title: `New seller to review: ${input.businessName}`, link: '/admin/sellers' });
      send = await sendVerificationEmail(db, user.id, user.email, user.full_name);
      return issue(db, user.id, meta);
    });
    await send?.();
    return session;
  } catch (err) {
    if (isUniqueViolation(err, 'users_email_key')) throw errors.emailTaken();
    if (isUniqueViolation(err, 'sellers_gstin_key')) throw errors.gstinTaken();
    throw err;
  }
}

export async function login(email: string, password: string, meta: ClientMeta): Promise<IssuedSession> {
  const user = await repo.findUserByEmail(pool, email);
  // Always run one argon2 verification so response time doesn't reveal whether the email exists.
  const ok = await verifyPassword(user?.password_hash ?? (await getDummyHash()), password);
  if (!user || !ok || user.status === 'DELETED') throw errors.invalidCredentials();
  if (user.status === 'SUSPENDED') throw errors.suspended();

  const newHash = needsRehash(user.password_hash) ? await hashPassword(password) : null;

  return withTransaction(async (db) => {
    await db.query(
      'UPDATE users SET last_login_at = now(), password_hash = COALESCE($2, password_hash) WHERE id = $1',
      [user.id, newHash],
    );
    return issue(db, user.id, meta);
  });
}

export async function refresh(rawToken: string | undefined, meta: ClientMeta): Promise<IssuedSession> {
  if (!rawToken) throw errors.refreshInvalid();
  const tokenHash = sha256Hex(rawToken);

  // Outcome is decided inside the transaction, but the reuse response is thrown
  // after COMMIT so that the family revocation is actually persisted.
  const result = await withTransaction(async (db) => {
    const session = await repo.findSessionByHashForUpdate(db, tokenHash);
    if (!session) return { kind: 'invalid' as const };

    if (session.revoked_at) {
      if (session.revoke_reason === 'ROTATED') {
        await repo.revokeFamily(db, session.family_id, 'REUSE_DETECTED');
        await writeAudit(db, {
          actorUserId: session.user_id,
          actorRole: null,
          action: 'REFRESH_TOKEN_REUSE_DETECTED',
          entityType: 'auth_session',
          entityId: session.family_id,
          ip: meta.ip,
          userAgent: meta.userAgent,
        });
        return { kind: 'reused' as const, userId: session.user_id };
      }
      return { kind: 'invalid' as const };
    }
    if (session.expires_at.getTime() <= Date.now()) {
      await repo.revokeSession(db, session.id, 'EXPIRED');
      return { kind: 'invalid' as const };
    }

    const user = await repo.findUserById(db, session.user_id);
    if (!user || user.status !== 'ACTIVE') {
      await repo.revokeFamily(db, session.family_id, 'ACCOUNT_INACTIVE');
      return { kind: 'invalid' as const };
    }

    const issued = await issue(db, user.id, meta, session.family_id);
    const { rows } = await db.query<{ id: string }>('SELECT id FROM auth_sessions WHERE token_hash = $1', [
      sha256Hex(issued.refreshToken),
    ]);
    await repo.revokeSession(db, session.id, 'ROTATED', rows[0]!.id);
    return { kind: 'ok' as const, issued };
  });

  if (result.kind === 'reused') {
    logger.warn({ userId: result.userId, ip: meta.ip }, 'refresh token reuse detected; session family revoked');
    throw errors.refreshReused();
  }
  if (result.kind === 'invalid') throw errors.refreshInvalid();
  return result.issued;
}

export async function logout(rawToken: string | undefined): Promise<void> {
  if (!rawToken) return;
  await pool.query(
    `UPDATE auth_sessions SET revoked_at = now(), revoke_reason = 'LOGOUT'
      WHERE token_hash = $1 AND revoked_at IS NULL`,
    [sha256Hex(rawToken)],
  );
}

/** Always succeeds from the caller's point of view: never reveals whether an email is registered. */
export async function forgotPassword(email: string): Promise<void> {
  const user = await repo.findUserByEmail(pool, email);
  if (!user || user.status !== 'ACTIVE') return;
  await sendPasswordReset(pool, { id: user.id, email: user.email, fullName: user.full_name }, 'SELF');
}

const ADMIN_RESET_TTL_MS = 24 * 3_600_000;

/**
 * Creates a single-use reset token and emails the link. `ADMIN`: an administrator started it for a
 * user who is locked out (the link lasts 24 hours instead of 30 minutes). Returns the link so the
 * admin console can show it in development, where no email is actually sent.
 */
export async function sendPasswordReset(db: Queryable, user: { id: string; email: string; fullName: string }, by: 'SELF' | 'ADMIN'): Promise<string> {
  const token = randomToken();
  await repo.insertEmailToken(db, {
    userId: user.id,
    purpose: 'RESET_PASSWORD',
    tokenHash: sha256Hex(token),
    expiresAt: new Date(Date.now() + (by === 'ADMIN' ? ADMIN_RESET_TTL_MS : RESET_TTL_MS)),
  });
  const url = `${env.appBaseUrl}/reset-password?token=${token}`;
  await sendMail(
    actionEmail({
      to: user.email,
      subject: 'Reset your ThreadKart password',
      greeting: `Hi ${user.fullName},`,
      body: by === 'ADMIN'
        ? 'The ThreadKart support team has sent you a link to choose a new password for your account.'
        : 'We received a request to reset your password. Use the button below to choose a new one.',
      cta: 'Reset password',
      url,
      footer: by === 'ADMIN'
        ? 'This link expires in 24 hours and can be used once. If you did not contact support, you can ignore this email; your password stays the same.'
        : 'This link expires in 30 minutes and can be used once. If you did not ask for this, ignore this email; your password stays the same.',
    }),
  );
  return url;
}

export async function resetPassword(token: string, password: string, meta: ClientMeta): Promise<void> {
  const passwordHash = await hashPassword(password);
  await withTransaction(async (db) => {
    const userId = await repo.consumeEmailToken(db, 'RESET_PASSWORD', sha256Hex(token));
    if (!userId) throw errors.tokenInvalid();
    // Completing a reset also proves ownership of the email address.
    await db.query(
      'UPDATE users SET password_hash = $2, email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1',
      [userId, passwordHash],
    );
    await repo.revokeAllUserSessions(db, userId, 'PASSWORD_CHANGED');
    await writeAudit(db, {
      actorUserId: userId,
      actorRole: null,
      action: 'PASSWORD_RESET',
      entityType: 'user',
      entityId: userId,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  });
}

export async function verifyEmail(token: string): Promise<void> {
  await withTransaction(async (db) => {
    const userId = await repo.consumeEmailToken(db, 'VERIFY_EMAIL', sha256Hex(token));
    if (!userId) throw errors.tokenInvalid();
    await db.query('UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1', [userId]);
  });
}

export async function resendVerification(userId: string): Promise<void> {
  let send: (() => Promise<void>) | undefined;
  await withTransaction(async (db) => {
    const user = await repo.findUserById(db, userId);
    if (!user || user.email_verified_at) return;
    send = await sendVerificationEmail(db, user.id, user.email, user.full_name);
  });
  await send?.();
}
