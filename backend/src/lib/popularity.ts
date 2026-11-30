import { pool } from '../db/pool.js';

/** Arbitrary constant: only one process refreshes at a time, even with several instances. */
const LOCK_KEY = 72_001;

/**
 * Recomputes product_popularity (popular sort, trending). CONCURRENTLY keeps the old rows
 * readable while it runs. Returns false if another process was already refreshing.
 */
export async function refreshPopularity(): Promise<boolean> {
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
    if (!rows[0]!.ok) return false;
    try {
      await client.query('REFRESH MATERIALIZED VIEW CONCURRENTLY product_popularity');
      return true;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}
