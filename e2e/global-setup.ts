/**
 * Checks the stack is up and creates a fresh, verified shopper for this run.
 * E-mail delivery is outside the browser journeys, so the verification flag is set in the database
 * (the verification flow itself is covered by the backend integration tests).
 */
import pg from 'pg';

export default async function globalSetup() {
  const base = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
  const api = process.env.E2E_API_URL ?? `${base}/api/v1`;
  const health = await fetch(`${api}/health`).catch(() => null);
  if (!health?.ok) throw new Error(`API not reachable at ${api}/health. Start the backend and frontend first (see e2e/playwright.config.ts).`);
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL so the test shopper can be marked verified.');

  const email = `e2e-shopper-${Date.now()}@example.com`;
  const password = 'Weave2026loom!';
  const res = await fetch(`${api}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: new URL(base).origin },
    body: JSON.stringify({ fullName: 'Asha E2E', email, password }),
  });
  if (res.status !== 201) throw new Error(`Could not register the test shopper: ${res.status} ${await res.text()}`);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await db.query('UPDATE users SET email_verified_at = now() WHERE email = $1', [email]);
  await db.end();

  process.env.E2E_SHOPPER_EMAIL = email;
  process.env.E2E_SHOPPER_PASSWORD = password;
}
