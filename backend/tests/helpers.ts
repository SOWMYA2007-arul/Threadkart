import request from 'supertest';
import { CSRF_COOKIE, CSRF_HEADER } from '@threadkart/shared';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { getOutbox } from '../src/lib/mailer.js';
import { hashPassword } from '../src/lib/password.js';

export const app = createApp({ credentialRateLimit: 1000 });

export const PASSWORD = 'Weave2026loom';

export interface ParsedCookie {
  value: string;
  attrs: Record<string, string | true>;
}

export function parseCookies(res: request.Response): Record<string, ParsedCookie> {
  const raw = res.headers['set-cookie'];
  const list: string[] = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: Record<string, ParsedCookie> = {};
  for (const line of list) {
    const [pair, ...attrParts] = line.split(';').map((s) => s.trim());
    const [name, ...v] = pair!.split('=');
    const attrs: Record<string, string | true> = {};
    for (const a of attrParts) {
      const [k, ...val] = a.split('=');
      attrs[k!.toLowerCase()] = val.length ? val.join('=') : true;
    }
    out[name!] = { value: decodeURIComponent(v.join('=')), attrs };
  }
  return out;
}

/** What the browser would hold after a response that set session cookies. */
export interface Session {
  accessToken: string;
  refresh: string;
  csrf: string;
  userId: string;
}

export function sessionFrom(res: request.Response): Session {
  const c = parseCookies(res);
  return { accessToken: res.body.accessToken, refresh: c.tk_rt!.value, csrf: c[CSRF_COOKIE]!.value, userId: res.body.user.id };
}

export const refreshWith = (s: Pick<Session, 'refresh' | 'csrf'>) =>
  request(app)
    .post('/api/v1/auth/refresh')
    .set('Cookie', [`tk_rt=${s.refresh}`, `${CSRF_COOKIE}=${s.csrf}`])
    .set(CSRF_HEADER, s.csrf);

export async function registerCustomer(email = 'asha@example.com') {
  const res = await request(app)
    .post('/api/v1/auth/register')
    .send({ fullName: 'Asha Patel', email, password: PASSWORD });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return sessionFrom(res);
}

export async function login(email: string, password = PASSWORD) {
  return request(app).post('/api/v1/auth/login').send({ email, password });
}

export async function createAdmin(email = 'admin@threadkart.test') {
  await pool.query(
    `INSERT INTO users (email, password_hash, role, full_name, email_verified_at)
     VALUES ($1, $2, 'ADMIN', 'Admin', now())`,
    [email, await hashPassword(PASSWORD)],
  );
  const res = await login(email);
  return sessionFrom(res);
}

/** Extracts ?token=... from the most recent email whose subject contains `subject`. */
export function tokenFromLastEmail(subject: string): string {
  const mail = [...getOutbox()].reverse().find((m) => m.subject.includes(subject));
  if (!mail) throw new Error(`no email with subject containing "${subject}"`);
  const m = mail.text.match(/token=([A-Za-z0-9_-]+)/);
  if (!m) throw new Error('no token in email');
  return m[1]!;
}
