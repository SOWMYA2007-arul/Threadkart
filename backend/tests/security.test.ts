/**
 * Security regression tests (Phase 10).
 *
 * 1. Authorisation matrix: every route is read from the router source files and classified. Each
 *    protected route must refuse anonymous callers (401) and callers with the wrong role (403),
 *    and must do so before validating the body. A new route that is not classified fails the suite,
 *    so access rules can't be forgotten.
 * 2. Hardening checks: injection, headers, CORS, token tampering, upload type sniffing, body size,
 *    webhook signatures, error responses that don't leak internals.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app, createAdmin, PASSWORD, registerCustomer, sessionFrom, type Session } from './helpers.js';

// ------------------------------------------------------------------------------------ routes

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface Route { method: Method; path: string; file: string }

/** Where each router file is mounted under /api/v1 (see src/app.ts). */
const MOUNTS: Record<string, string> = {
  'auth/auth.routes.ts': '/auth',
  'users/users.routes.ts': '/users',
  'health/health.routes.ts': '/health',
  'seller/seller.routes.ts': '/seller',
  'admin/admin.routes.ts': '/admin',
};

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.routes.ts') ? [p] : [];
  });
}

function discoverRoutes(): Route[] {
  const root = resolve(import.meta.dirname, '../src/modules');
  const out: Route[] = [];
  for (const file of walk(root)) {
    const rel = relative(root, file).replaceAll('\\', '/');
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/\b[a-zA-Z]+\.(get|post|put|patch|delete)\(\s*'(\/[^']*)'/g)) {
      const prefix = MOUNTS[rel] ?? '';
      const path = `/api/v1${prefix}${m[2] === '/' ? '' : m[2]}`;
      out.push({ method: m[1] as Method, path, file: rel });
    }
  }
  return out;
}

type Access = 'PUBLIC' | 'ANY_USER' | 'CUSTOMER' | 'SELLER' | 'ADMIN';

/** Public routes, listed one by one on purpose. Everything else must need a session. */
const PUBLIC = new Set([
  'get /api/v1/health',
  'post /api/v1/auth/register',
  'post /api/v1/auth/register/seller',
  'post /api/v1/auth/login',
  'post /api/v1/auth/refresh', // protected by the refresh cookie + CSRF instead (tested in auth.test.ts)
  'post /api/v1/auth/logout',
  'post /api/v1/auth/forgot-password',
  'post /api/v1/auth/reset-password',
  'post /api/v1/auth/verify-email',
  'get /api/v1/categories',
  'get /api/v1/products',
  'get /api/v1/products/compare',
  'get /api/v1/products/:id',
  'get /api/v1/products/:id/reviews',
  'get /api/v1/products/:id/matches',
  'get /api/v1/discover',
  'get /api/v1/collections/:slug',
  'post /api/v1/events/product',
  'post /api/v1/ai/image-search',
  'get /api/v1/ai/image-search/status',
  'post /api/v1/assistant/chat',
  'get /api/v1/assistant/status',
  'post /api/v1/payments/webhook', // authenticated by the provider's HMAC signature instead
]);

/** Routes for any signed-in user, whatever their role. */
const ANY_USER = new Set([
  'post /api/v1/auth/verify-email/resend',
  'get /api/v1/users/me',
  'patch /api/v1/users/me',
  'post /api/v1/users/me/password',
  'get /api/v1/notifications',
  'post /api/v1/notifications/read',
  'get /api/v1/products/:id/reviews/eligibility', // answers canReview: false for non-customers
]);

const CUSTOMER_PREFIXES = ['/api/v1/cart', '/api/v1/wishlist', '/api/v1/users/me/addresses', '/api/v1/checkout', '/api/v1/orders', '/api/v1/payments/'];

function classify(r: Route): Access | undefined {
  const key = `${r.method} ${r.path}`;
  if (PUBLIC.has(key)) return 'PUBLIC';
  if (ANY_USER.has(key)) return 'ANY_USER';
  if (r.path.startsWith('/api/v1/admin/')) return 'ADMIN';
  if (r.path.startsWith('/api/v1/seller/')) return 'SELLER';
  if (key === 'post /api/v1/products/:id/reviews') return 'CUSTOMER';
  if (CUSTOMER_PREFIXES.some((p) => r.path.startsWith(p))) return 'CUSTOMER';
  return undefined;
}

const UUID = '00000000-0000-4000-8000-000000000000';
const concrete = (path: string) => path.replace(':slug', 'cotton').replace(/:\w+/g, UUID);

function call(r: Route, token?: string) {
  const req = request(app)[r.method](concrete(r.path));
  if (token) req.set('Authorization', `Bearer ${token}`);
  return r.method === 'get' || r.method === 'delete' ? req : req.send({});
}

const routes = discoverRoutes();

describe('authorisation matrix (every route)', () => {
  it('finds the routes and classifies every one of them', () => {
    expect(routes.length).toBeGreaterThan(90);
    const unclassified = routes.filter((r) => !classify(r)).map((r) => `${r.method.toUpperCase()} ${r.path} (${r.file})`);
    expect(unclassified, 'add new routes to the access lists in security.test.ts').toEqual([]);
    const listed = [...PUBLIC, ...ANY_USER];
    const known = new Set(routes.map((r) => `${r.method} ${r.path}`));
    expect(listed.filter((k) => !known.has(k)), 'stale entries in the access lists').toEqual([]);
  });

  let customer: Session;
  let seller: Session;
  let admin: Session;
  // setup.ts truncates users before each test, so sessions are created inside the tests that need them.
  async function sessions() {
    customer = await registerCustomer('matrix-customer@example.com');
    const s = await request(app).post('/api/v1/auth/register/seller').send({
      fullName: 'Matrix Seller', email: 'matrix-seller@example.com', password: PASSWORD, businessName: 'Matrix Mills', sellerType: 'WEAVER',
    });
    seller = sessionFrom(s);
    admin = await createAdmin('matrix-admin@threadkart.test');
  }

  it('protected routes refuse anonymous callers with 401 before looking at the request', async () => {
    const failures: string[] = [];
    for (const r of routes.filter((x) => classify(x) !== 'PUBLIC')) {
      const res = await call(r);
      if (res.status !== 401) failures.push(`${r.method.toUpperCase()} ${r.path} → ${res.status}`);
    }
    expect(failures).toEqual([]);
  });

  it('a forged or expired token is treated as no token', async () => {
    const forged = jwt.sign({ sub: UUID, role: 'ADMIN' }, 'not-the-server-secret', { expiresIn: '5m' });
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: UUID, role: 'ADMIN' })).toString('base64url')}.`;
    for (const token of [forged, none, 'garbage']) {
      expect((await request(app).get('/api/v1/admin/overview').set('Authorization', `Bearer ${token}`)).status).toBe(401);
      expect((await request(app).get('/api/v1/users/me').set('Authorization', `Bearer ${token}`)).status).toBe(401);
    }
  });

  it('each role is refused (403) on every route meant for another role', async () => {
    await sessions();
    const who: Record<Exclude<Access, 'PUBLIC' | 'ANY_USER'>, Session[]> = {
      ADMIN: [customer, seller],
      SELLER: [customer, admin],
      CUSTOMER: [seller, admin],
    };
    const names = new Map([[customer, 'customer'], [seller, 'seller'], [admin, 'admin']]);
    const failures: string[] = [];
    for (const r of routes) {
      const access = classify(r);
      if (access === 'PUBLIC' || access === 'ANY_USER' || !access) continue;
      for (const s of who[access]) {
        const res = await call(r, s.accessToken);
        if (res.status !== 403) failures.push(`${names.get(s)} ${r.method.toUpperCase()} ${r.path} → ${res.status}`);
      }
    }
    expect(failures).toEqual([]);
  });
  // Suspension revoking sessions is covered in auth.test.ts ('blocks suspended accounts from login and refresh').
});

// ------------------------------------------------------------------------------- hardening

describe('hardening', () => {
  const bearer = (s: Session) => ({ Authorization: `Bearer ${s.accessToken}` });

  it('search, filters and ids are parameterised: SQL in user input is just text', async () => {
    const { seed } = await import('../scripts/seed.js');
    const { pool } = await import('../src/db/pool.js');
    await seed({ syntheticEvents: false });
    const before = (await pool.query('SELECT count(*)::int AS n FROM products')).rows[0].n as number;
    for (const q of [`' OR 1=1 --`, `cotton'; DROP TABLE products; --`, `%' UNION SELECT password_hash FROM users --`, `\\'; SELECT pg_sleep(5); --`]) {
      const res = await request(app).get('/api/v1/products').query({ q });
      expect(res.status, q).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain('$argon2');
    }
    // Sorting and filters are whitelisted, not interpolated.
    expect((await request(app).get('/api/v1/products').query({ sort: 'price; DROP TABLE products' })).status).toBe(400);
    expect((await request(app).get('/api/v1/products').query({ category: `x' OR '1'='1` })).status).toBeOneOf([400, 404]);
    expect((await request(app).get(`/api/v1/products/${encodeURIComponent(`1' OR '1'='1`)}`)).status).toBe(404);
    expect((await pool.query('SELECT count(*)::int AS n FROM products')).rows[0].n).toBe(before);
  });

  it('profile updates ignore fields a user must not set (no mass assignment)', async () => {
    const c = await registerCustomer('mass@example.com');
    const res = await request(app).patch('/api/v1/users/me').set(bearer(c)).send({ fullName: 'Asha P', role: 'ADMIN', status: 'ACTIVE', emailVerifiedAt: '2020-01-01' });
    expect(res.status).toBeOneOf([200, 400]);
    const me = await request(app).get('/api/v1/users/me').set(bearer(c));
    expect(me.body.user.role).toBe('CUSTOMER');
    expect((await request(app).get('/api/v1/admin/overview').set(bearer(c))).status).toBe(403);
  });

  it('a seller cannot read or change another seller’s listings or stock', async () => {
    const { seed, SAMPLE_SELLER_PASSWORD } = await import('../scripts/seed.js');
    const { pool } = await import('../src/db/pool.js');
    await seed({ syntheticEvents: false });
    const ganga = sessionFrom(await request(app).post('/api/v1/auth/login').send({ email: 'ganga@sample.threadkart.local', password: SAMPLE_SELLER_PASSWORD }));
    const { rows } = await pool.query(
      `SELECT p.id AS product_id, v.id AS variant_id FROM products p JOIN product_variants v ON v.product_id = p.id
         JOIN sellers s ON s.id = p.seller_id JOIN users u ON u.id = s.user_id
        WHERE u.email = 'kaveri@sample.threadkart.local' LIMIT 1`,
    );
    const other = rows[0] as { product_id: string; variant_id: string };
    expect(other).toBeTruthy();
    expect((await request(app).get(`/api/v1/seller/products/${other.product_id}`).set(bearer(ganga))).status).toBe(404);
    expect((await request(app).post(`/api/v1/seller/inventory/${other.variant_id}/adjust`).set(bearer(ganga)).send({ delta: 1000, reason: 'RESTOCK', note: 'x' })).status).toBeOneOf([400, 404]);
    expect((await request(app).get(`/api/v1/seller/inventory/${other.variant_id}/movements`).set(bearer(ganga))).status).toBe(404);
  });

  it('sends security headers on API responses', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'self'");
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('CORS only admits the configured frontend origin, with credentials', async () => {
    const ok = await request(app).get('/api/v1/health').set('Origin', 'http://localhost:5173');
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    const evil = await request(app).get('/api/v1/health').set('Origin', 'https://evil.example');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const preflight = await request(app).options('/api/v1/auth/refresh').set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'POST');
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('state-changing cookie endpoints refuse other origins even with a valid CSRF pair', async () => {
    const c = await registerCustomer('origin@example.com');
    const res = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'https://evil.example')
      .set('Cookie', [`tk_rt=${c.refresh}`, `tk_csrf=${c.csrf}`])
      .set('X-CSRF-Token', c.csrf);
    expect(res.status).toBe(403);
  });

  it('rejects oversized JSON bodies', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'a@b.co', password: 'x'.repeat(200_000) });
    expect(res.status).toBe(413);
    expect(res.body.error).toBeTruthy();
  });

  it('error responses use the standard envelope and never include stack traces or SQL', async () => {
    const responses: [string, request.Response][] = [
      ['unknown route', await request(app).get('/api/v1/nope')],
      ['malformed JSON', await request(app).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"email":')],
      ['bad filter', await request(app).get('/api/v1/products').query({ priceMin: 'abc' })],
      ['no session', await request(app).get('/api/v1/users/me')],
    ];
    for (const [what, res] of responses) {
      expect(res.body.error?.code, what).toBeTruthy();
      const text = JSON.stringify(res.body);
      expect(text).not.toMatch(/\bat \S+\.(ts|js):\d+|node_modules|SELECT |syntax error/);
      expect(res.body.error.requestId ?? res.headers['x-request-id']).toBeTruthy();
    }
  });

  it('static media cannot be used to read files outside the upload folder', async () => {
    for (const p of ['/media/uploads/../../package.json', '/media/uploads/%2e%2e/%2e%2e/package.json', '/media/uploads/..%2f..%2f.env', '/media/uploads/private/x.pdf', '/media/uploads/.env']) {
      const res = await request(app).get(p);
      expect(res.status, p).toBeOneOf([400, 403, 404]);
      expect(res.text).not.toContain('"name": "@threadkart');
    }
  });

  it('audit history is append-only: rows can be added but not changed or deleted', async () => {
    const { pool } = await import('../src/db/pool.js');
    const { rows } = await pool.query(`INSERT INTO audit_logs (action, entity_type, entity_id) VALUES ('TEST_EVENT', 'TEST', 'x') RETURNING id`);
    await expect(pool.query(`UPDATE audit_logs SET action = 'TAMPERED' WHERE id = $1`, [rows[0].id])).rejects.toThrow(/append-only/);
    await expect(pool.query('DELETE FROM audit_logs WHERE id = $1', [rows[0].id])).rejects.toThrow(/append-only/);
    expect((await pool.query('SELECT action FROM audit_logs WHERE id = $1', [rows[0].id])).rows[0].action).toBe('TEST_EVENT');
  });

  it('user-supplied request ids are only echoed when they look like ids (no header injection)', async () => {
    const good = await request(app).get('/api/v1/health').set('X-Request-Id', 'abc12345-trace');
    expect(good.headers['x-request-id']).toBe('abc12345-trace');
    const bad = await request(app).get('/api/v1/health').set('X-Request-Id', '<script>alert(1)</script>');
    expect(bad.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

// ----------------------------------------------------------------- production configuration

describe('production configuration guard', () => {
  /** Loads env.ts in a fresh process (it validates at import time and exits on problems). */
  async function loadEnv(overrides: Record<string, string>) {
    const { spawnSync } = await import('node:child_process');
    const base = {
      PATH: process.env.PATH ?? '',
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://u:p@db:5432/threadkart',
      FRONTEND_ORIGIN: 'https://threadkart.example',
      JWT_ACCESS_SECRET: 'a'.repeat(48),
      ANALYTICS_HASH_SECRET: 'b'.repeat(48),
      PAYMENT_PROVIDER: 'razorpay',
      RAZORPAY_KEY_ID: 'rzp_test_x',
      RAZORPAY_KEY_SECRET: 'c'.repeat(24),
      RAZORPAY_WEBHOOK_SECRET: 'd'.repeat(24),
      STORAGE_DRIVER: 'cloudinary',
      CLOUDINARY_CLOUD_NAME: 'demo',
      CLOUDINARY_API_KEY: '123',
      CLOUDINARY_API_SECRET: 'e'.repeat(24),
    };
    const r = spawnSync(process.execPath, ['--import', 'tsx', '-e', "await import('./src/config/env.ts'); console.log('OK')"], {
      cwd: resolve(import.meta.dirname, '..'),
      env: { ...base, ...overrides },
      encoding: 'utf8',
    });
    return { ok: r.status === 0 && r.stdout.includes('OK'), stderr: r.stderr };
  }

  it('accepts a complete production configuration', async () => {
    const r = await loadEnv({});
    expect(r.stderr).toBe('');
    expect(r.ok).toBe(true);
  });

  it.each([
    ['the mock payment provider', { PAYMENT_PROVIDER: 'mock' }, /mock payment provider/],
    ['local file storage', { STORAGE_DRIVER: 'local' }, /Local file storage/],
    ['insecure cookies', { COOKIE_SECURE: 'false' }, /COOKIE_SECURE/],
    ['an http frontend origin', { FRONTEND_ORIGIN: 'http://threadkart.example' }, /https:\/\//],
    ['a short JWT secret', { JWT_ACCESS_SECRET: 'replace-with-48-random-bytes' }, /JWT_ACCESS_SECRET/], // pragma: allowlist secret
    ['a weak brute-force limit', { AUTH_CREDENTIAL_LIMIT: '500' }, /AUTH_CREDENTIAL_LIMIT/],
  ])('refuses to start with %s', async (_what, overrides, message) => {
    const r = await loadEnv(overrides);
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(message);
  });
});
