import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app, createAdmin, login, PASSWORD, refreshWith, registerCustomer, sessionFrom } from './helpers.js';

const get = (path: string, token?: string) => {
  const r = request(app).get(path);
  return token ? r.set('Authorization', `Bearer ${token}`) : r;
};

async function registerSeller() {
  const res = await request(app).post('/api/v1/auth/register/seller').send({
    fullName: 'Meera Iyer', email: 'meera@kanchi.in', password: PASSWORD, businessName: 'Kanchi Weaves', sellerType: 'WEAVER',
  });
  return sessionFrom(res);
}

describe('role-based access control (server-side)', () => {
  it('requires authentication', async () => {
    expect((await get('/api/v1/seller/me')).status).toBe(401);
    expect((await get('/api/v1/admin/overview')).status).toBe(401);
  });

  it('customers cannot reach seller or admin APIs', async () => {
    const c = await registerCustomer();
    expect((await get('/api/v1/seller/me', c.accessToken)).status).toBe(403);
    expect((await get('/api/v1/admin/overview', c.accessToken)).status).toBe(403);
  });

  it('sellers see only their own profile and cannot reach admin APIs', async () => {
    const s = await registerSeller();
    const res = await get('/api/v1/seller/me', s.accessToken);
    expect(res.status).toBe(200);
    expect(res.body.seller).toMatchObject({ businessName: 'Kanchi Weaves', status: 'PENDING', sellerType: 'WEAVER' });
    expect((await get('/api/v1/admin/overview', s.accessToken)).status).toBe(403);
  });

  it('admins can reach the admin overview', async () => {
    await registerCustomer();
    await registerSeller();
    const a = await createAdmin();
    const res = await get('/api/v1/admin/overview', a.accessToken);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ users: { customers: 1, sellers: 1, admins: 1 }, pendingSellerApprovals: 1 });
  });

  it('there is no public way to register as admin', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({ fullName: 'Eve', email: 'eve@x.com', password: PASSWORD, role: 'ADMIN' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('CUSTOMER'); // unknown fields are stripped
  });
});

describe('profile', () => {
  it('updates name and phone', async () => {
    const s = await registerCustomer();
    const res = await request(app)
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${s.accessToken}`)
      .send({ fullName: 'Asha P.', phone: '9876543210' });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ fullName: 'Asha P.', phone: '9876543210' });

    const clear = await request(app).patch('/api/v1/users/me').set('Authorization', `Bearer ${s.accessToken}`).send({ phone: '' });
    expect(clear.body.user.phone).toBeNull();
  });

  it('changing password keeps this device signed in and signs out the others', async () => {
    const laptop = await registerCustomer();
    const phone = sessionFrom(await login('asha@example.com'));

    const bad = await request(app)
      .post('/api/v1/users/me/password')
      .set('Authorization', `Bearer ${laptop.accessToken}`)
      .send({ currentPassword: 'wrong', newPassword: 'Changed2026loom' });
    expect(bad.status).toBe(400);

    await request(app)
      .post('/api/v1/users/me/password')
      .set('Authorization', `Bearer ${laptop.accessToken}`)
      .send({ currentPassword: PASSWORD, newPassword: 'Changed2026loom' })
      .expect(200);

    expect((await refreshWith(laptop)).status).toBe(200);
    expect((await refreshWith(phone)).status).toBe(401);
  });
});

describe('platform', () => {
  it('health check reports the database', async () => {
    const res = await get('/api/v1/health');
    expect(res.body).toMatchObject({ status: 'ok', db: 'ok' });
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('unknown routes return the standard error envelope', async () => {
    const res = await get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('serves the OpenAPI document and security headers', async () => {
    const res = await get('/api/v1/openapi.json');
    expect(res.body.openapi).toBe('3.1.0');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('rejects malformed JSON cleanly', async () => {
    const res = await request(app).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"email":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});
