import { afterAll, beforeEach } from 'vitest';
import { closePool, pool } from '../src/db/pool.js';
import { clearOutbox } from '../src/lib/mailer.js';

beforeEach(async () => {
  // TRUNCATE bypasses the audit_logs row trigger (it's a statement, not a row DELETE).
  await pool.query('TRUNCATE users, audit_logs, search_events, search_queries RESTART IDENTITY CASCADE');
  clearOutbox();
});

afterAll(async () => {
  await closePool();
});
