import type pg from 'pg';
import { pool } from './pool.js';

/**
 * Runs `fn` inside a single database transaction.
 * Commits if `fn` resolves, rolls back if it throws, and always releases the client.
 * All multi-step writes (registration, token rotation, checkout later) go through this.
 */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
