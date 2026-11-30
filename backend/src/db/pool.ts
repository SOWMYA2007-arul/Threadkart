import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

// Return NUMERIC as string (exact money/metre values); convert explicitly where needed.
// Return BIGINT (int8) as number: our identity ids stay well below 2^53.
pg.types.setTypeParser(20, (v) => Number.parseInt(v, 10));

export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: env.DATABASE_POOL_MAX,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  // Typo-tolerant search uses the indexable `<%` operator (catalogue.repo.ts), whose cut-off is this
  // session setting: 0.5 = at least half the query's trigrams appear in a word run of the name.
  options: '-c pg_trgm.word_similarity_threshold=0.5',
});

pool.on('error', (err) => logger.error({ err }, 'unexpected idle Postgres client error'));

/** Anything that can run a query: the pool, or a client inside a transaction. */
export type Queryable = Pick<pg.Pool, 'query'> | pg.PoolClient;

export async function closePool(): Promise<void> {
  await pool.end();
}
