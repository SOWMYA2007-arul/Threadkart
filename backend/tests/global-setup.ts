/**
 * Runs once before all test files:
 *   1. (Re)creates the test database named in TEST_DATABASE_URL.
 *   2. Applies every migration with the real migration runner.
 *
 * pgvector: CI and Docker use the pgvector image, so migrations run unchanged.
 * If the extension is NOT installed on the test server (e.g. a bare local Postgres),
 * vector columns are swapped for REAL[] and HNSW indexes are skipped, test-only.
 * Phase 1 does not touch vector tables; AI-phase tests will require real pgvector.
 */
import pg from 'pg';
import { migrateUp } from '../src/db/migrator.js';

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgresql://threadkart:threadkart@localhost:5432/threadkart_test';

export default async function setup() {
  const url = new URL(TEST_DB);
  const dbName = url.pathname.slice(1);
  if (!dbName.endsWith('_test')) throw new Error(`Refusing to reset non-test database "${dbName}"`);

  const adminUrl = new URL(TEST_DB);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();

  const pool = new pg.Pool({ connectionString: TEST_DB, max: 1 });
  const client = await pool.connect();
  try {
    const { rows } = await client.query("SELECT 1 FROM pg_available_extensions WHERE name = 'vector'");
    const hasVector = rows.length > 0;
    if (!hasVector) {
      console.warn('[tests] pgvector not available on this server: using REAL[] stand-ins for vector columns');
    }
    await migrateUp(client, {
      transformSql: hasVector
        ? undefined
        : (sql) =>
            sql
              .replace(/VECTOR\(\d+\)/g, 'REAL[]')
              .replace(/^.*USING hnsw.*$/gm, '')
              .replace(/^CREATE EXTENSION IF NOT EXISTS vector;.*$/m, ''),
    });
  } finally {
    client.release();
    await pool.end();
  }
}
