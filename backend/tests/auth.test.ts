import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { CSRF_COOKIE, CSRF_HEADER } from '@threadkart/shared';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { getOutbox } from '../src/lib/mailer.js';
import {
  app,
  login,
  parseCookies,
  PASSWORD,
  refreshWith,
  registerCustomer,
  sessionFrom,
  tokenFromLastEmail,
} from './helpers.js';

const me = (token: string) => request(app).get('/api/v1/users/me').set('Authorization', `Bearer ${token}`);

describe('registration', () => {
  it('creates a customer, sets secure session cookies and sends a verification email', async () => {
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({ fullName: '  Asha Patel ', email: 'Asha@Example.COM', password: PASSWORD });

    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'asha@example.com', fullName: 'Asha Patel', role: 'CUSTOMER', emailVerified: false });
    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(res.body).not.toHaveProperty('refreshToken'); // never in JSON

    const c = parseCookies(res);
    expect(c.tk_rt?.attrs).toMatchObject({ httponly: true, path: '/api/v1/auth', samesite: 'Strict' });
    expect(c[CSRF_COOKIE]?.attrs.httponly).toBeUndefined();

    const { rows } = await pool.query('SELECT password_hash FROM users');
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
    const { rows: profile } = await pool.query('SELECT buyer_type FROM customer_profiles');
    expect(profile[0].buyer_type).toBe('RETAIL');

    expect(getOutbox().map((m) => m.subject)).toContain('Verify your ThreadKart email');
  });

  it('rejects duplicate emails case-insensitively', async () => {
    await registerCustomer('asha@example.com');
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({ fullName: 'Someone', email: 'ASHA@example.com', password: PASSWORD });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('returns field-level validation errors', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({ fullName: 'A', email: 'nope', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const paths = res.body.error.details.map((d: { path: string }) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['fullName', 'email', 'password']));
  });

  it('registers a seller in PENDING state and rejects a duplicate GSTIN', async () => {
    const body = { fullName: 'Ravi Shah', email: 'ravi@surat.in', password: PASSWORD, businessName: 'Surat Silk Mills', sellerType: 'MANUFACTURER', gstin: '24abcde1234f1z5' };
    const res = await request(app).post('/api/v1/auth/register/seller').send(body);
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('SELLER');
    expect(res.body.user.seller).toMatchObject({ businessName: 'Surat Silk Mills', status: 'PENDING' });

    const dup = await request(app).post('/api/v1/auth/register/seller').send({ ...body, email: 'other@surat.in' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('GSTIN_TAKEN');
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM users');
    expect(rows[0].n).toBe(1); // failed registration rolled back completely
  });
});

describe('login', () => {
  it('signs in with correct credentials and the access token works', async () => {
    await registerCustomer();
    const res = await login('ASHA@example.com');
    expect(res.status).toBe(200);
    const meRes = await me(res.body.accessToken);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe('asha@example.com');
  });

  it('gives the same error for a wrong password and an unknown email', async () => {
    await registerCustomer();
    const wrong = await login('asha@example.com', 'WrongPassword1');
    const unknown = await login('nobody@example.com');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(unknown.body.error.message).toBe(wrong.body.error.message);
  });

  it('blocks suspended accounts from login and refresh', async () => {
    const s = await registerCustomer();
    await pool.query("UPDATE users SET status = 'SUSPENDED'");
    expect((await login('asha@example.com')).body.error.code).toBe('ACCOUNT_SUSPENDED');
    expect((await refreshWith(s)).status).toBe(401);
  });

  it('rate-limits credential attempts', async () => {
    const limited = createApp({ credentialRateLimit: 3 });
    const attempt = () => request(limited).post('/api/v1/auth/login').send({ email: 'x@example.com', password: 'bad' });
    for (let i = 0; i < 3; i++) expect((await attempt()).status).toBe(401);
    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });
});

describe('access tokens', () => {
  it('rejects missing, tampered, alg=none and expired tokens', async () => {
    const s = await registerCustomer();
    expect((await request(app).get('/api/v1/users/me')).status).toBe(401);

    const [h, p] = s.accessToken.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p!, 'base64url').toString()), role: 'ADMIN' })).toString('base64url');
    expect((await me(`${h}.${forgedPayload}.${s.accessToken.split('.')[2]}`)).status).toBe(401);

    const none = jwt.sign({ role: 'ADMIN', sid: 'x' }, '', { algorithm: 'none', subject: s.userId });
    expect((await me(none)).status).toBe(401);

    const expired = jwt.sign({ role: 'CUSTOMER', sid: 'x' }, 'test-access-secret-that-is-at-least-32-chars', {
      algorithm: 'HS256', subject: s.userId, issuer: 'threadkart-api', audience: 'threadkart-web', expiresIn: -10,
    });
    const res = await me(expired);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
  });
});

describe('refresh token rotation', () => {
  it('requires a matching CSRF header', async () => {
    const s = await registerCustomer();
    const noHeader = await request(app).post('/api/v1/auth/refresh').set('Cookie', [`tk_rt=${s.refresh}`, `${CSRF_COOKIE}=${s.csrf}`]);
    expect(noHeader.status).toBe(403);
    expect(noHeader.body.error.code).toBe('CSRF_FAILED');

    const mismatch = await refreshWith({ refresh: s.refresh, csrf: s.csrf }).set(CSRF_HEADER, 'attacker-guess');
    expect(mismatch.status).toBe(403);

    const foreignOrigin = await refreshWith(s).set('Origin', 'https://evil.example');
    expect(foreignOrigin.status).toBe(403);
  });

  it('rotates on every refresh and stores only hashes', async () => {
    const s1 = await registerCustomer();
    const r = await refreshWith(s1).set('Origin', 'http://localhost:5173');
    expect(r.status).toBe(200);
    const s2 = sessionFrom(r);
    expect(s2.refresh).not.toBe(s1.refresh);
    expect((await me(s2.accessToken)).status).toBe(200);

    const { rows } = await pool.query('SELECT token_hash, revoke_reason, replaced_by FROM auth_sessions ORDER BY created_at');
    expect(rows).toHaveLength(2);
    expect(rows.map((x) => x.token_hash)).not.toContain(s1.refresh);
    expect(rows[0]).toMatchObject({ revoke_reason: 'ROTATED' });
    expect(rows[0].replaced_by).not.toBeNull();
  });

  it('detects reuse of a rotated token and revokes the whole family', async () => {
    const s1 = await registerCustomer();
    const s2 = sessionFrom(await refreshWith(s1));

    const replay = await refreshWith(s1); // attacker replays the stolen old token
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('REFRESH_REUSED');

    const legit = await refreshWith(s2); // the legitimate newer token is now dead too
    expect(legit.status).toBe(401);

    const { rows } = await pool.query("SELECT action FROM audit_logs WHERE action = 'REFRESH_TOKEN_REUSE_DETECTED'");
    expect(rows).toHaveLength(1);
  });

  it('logout revokes the session and clears cookies', async () => {
    const s = await registerCustomer();
    const out = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', [`tk_rt=${s.refresh}`, `${CSRF_COOKIE}=${s.csrf}`])
      .set(CSRF_HEADER, s.csrf);
    expect(out.status).toBe(204);
    expect(parseCookies(out).tk_rt?.value).toBe('');
    expect((await refreshWith(s)).status).toBe(401);
  });

  it('rejects expired refresh tokens', async () => {
    const s = await registerCustomer();
    await pool.query("UPDATE auth_sessions SET expires_at = now() - interval '1 minute'");
    expect((await refreshWith(s)).body.error.code).toBe('REFRESH_INVALID');
  });
});

describe('password reset', () => {
  it('does not reveal whether an email exists', async () => {
    const res = await request(app).post('/api/v1/auth/forgot-password').send({ email: 'ghost@example.com' });
    expect(res.status).toBe(202);
    expect(getOutbox()).toHaveLength(0);
  });

  it('resets the password once, verifies email and signs out every session', async () => {
    const s = await registerCustomer();
    await request(app).post('/api/v1/auth/forgot-password').send({ email: 'asha@example.com' }).expect(202);
    const token = tokenFromLastEmail('Reset');

    const newPassword = 'NewLoom2026weft';
    await request(app).post('/api/v1/auth/reset-password').send({ token, password: newPassword }).expect(200);

    expect((await login('asha@example.com')).status).toBe(401);
    expect((await login('asha@example.com', newPassword)).status).toBe(200);
    expect((await refreshWith(s)).status).toBe(401);

    const again = await request(app).post('/api/v1/auth/reset-password').send({ token, password: 'Another2026pass' });
    expect(again.body.error.code).toBe('TOKEN_INVALID');

    const { rows } = await pool.query('SELECT email_verified_at FROM users');
    expect(rows[0].email_verified_at).not.toBeNull();
  });

  it('only the newest reset link works', async () => {
    await registerCustomer();
    await request(app).post('/api/v1/auth/forgot-password').send({ email: 'asha@example.com' });
    const first = tokenFromLastEmail('Reset');
    await request(app).post('/api/v1/auth/forgot-password').send({ email: 'asha@example.com' });
    const res = await request(app).post('/api/v1/auth/reset-password').send({ token: first, password: 'NewLoom2026weft' });
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });
});

describe('email verification', () => {
  it('verifies with the emailed token', async () => {
    const s = await registerCustomer();
    const token = tokenFromLastEmail('Verify');
    await request(app).post('/api/v1/auth/verify-email').send({ token }).expect(200);
    expect((await me(s.accessToken)).body.user.emailVerified).toBe(true);
    const reuse = await request(app).post('/api/v1/auth/verify-email').send({ token });
    expect(reuse.status).toBe(400);
  });
});
