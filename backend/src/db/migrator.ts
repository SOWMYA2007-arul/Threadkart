/**
 * Minimal plain-SQL migration runner.
 *
 * - Files live in database/migrations as NNNN_name.up.sql / NNNN_name.down.sql
 * - Each migration runs in its own transaction together with its bookkeeping row,
 *   so a failed migration leaves no partial state.
 * - A SHA-256 checksum is stored; editing an already-applied file is reported as an error.
 * - A Postgres advisory lock prevents two processes migrating at once.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type pg from 'pg';

// Works both from src/ (tsx) and dist/src/ (compiled).
export const MIGRATIONS_DIR =
  [
    resolve(import.meta.dirname, '../../../database/migrations'),
    resolve(import.meta.dirname, '../../../../database/migrations'),
  ].find((p) => existsSync(p)) ?? resolve(process.cwd(), 'database/migrations');
const LOCK_KEY = 727_001; // arbitrary constant shared by all ThreadKart migrators

export interface MigrationFile {
  version: string; // "0001"
  name: string; // "0001_initial_schema"
  upPath: string;
  downPath: string | null;
}

export interface MigrateOptions {
  dir?: string;
  /** Test-only hook to rewrite SQL before execution. Never used by the CLI. */
  transformSql?: (sql: string, migration: MigrationFile) => string;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function listMigrations(dir = MIGRATIONS_DIR): MigrationFile[] {
  const files = readdirSync(dir);
  return files
    .filter((f) => /^\d{4}_[a-z0-9_]+\.up\.sql$/.test(f))
    .sort()
    .map((f) => {
      const name = f.replace(/\.up\.sql$/, '');
      const down = `${name}.down.sql`;
      return {
        version: name.slice(0, 4),
        name,
        upPath: join(dir, f),
        downPath: files.includes(down) ? join(dir, down) : null,
      };
    });
}

async function ensureTable(client: pg.PoolClient) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version     CHAR(4) PRIMARY KEY,
      name        TEXT        NOT NULL,
      checksum    CHAR(64)    NOT NULL,
      applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
}

async function applied(client: pg.PoolClient) {
  const { rows } = await client.query<{ version: string; name: string; checksum: string }>(
    'SELECT version, name, checksum FROM schema_migrations ORDER BY version',
  );
  return new Map(rows.map((r) => [r.version, r]));
}

async function withLock<T>(client: pg.PoolClient, fn: () => Promise<T>): Promise<T> {
  await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  try {
    return await fn();
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
  }
}

export async function migrateUp(client: pg.PoolClient, opts: MigrateOptions = {}): Promise<string[]> {
  return withLock(client, async () => {
    await ensureTable(client);
    const done = await applied(client);
    const ran: string[] = [];

    for (const m of listMigrations(opts.dir)) {
      const sql = readFileSync(m.upPath, 'utf8');
      const checksum = sha256(sql);
      const prev = done.get(m.version);
      if (prev) {
        if (prev.checksum !== checksum) {
          throw new Error(
            `Migration ${m.name} was modified after being applied. ` +
              'Create a new migration instead of editing an applied one.',
          );
        }
        continue;
      }
      const toRun = opts.transformSql ? opts.transformSql(sql, m) : sql;
      try {
        await client.query('BEGIN');
        await client.query(toRun);
        await client.query('INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [
          m.version,
          m.name,
          checksum,
        ]);
        await client.query('COMMIT');
        ran.push(m.name);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${m.name} failed: ${(err as Error).message}`, { cause: err });
      }
    }
    return ran;
  });
}

export async function migrateDown(client: pg.PoolClient, opts: MigrateOptions = {}): Promise<string | null> {
  return withLock(client, async () => {
    await ensureTable(client);
    const { rows } = await client.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1',
    );
    const last = rows[0];
    if (!last) return null;
    const m = listMigrations(opts.dir).find((x) => x.version === last.version);
    if (!m?.downPath) throw new Error(`No down migration found for version ${last.version}`);
    const sql = readFileSync(m.downPath, 'utf8');
    try {
      await client.query('BEGIN');
      await client.query(opts.transformSql ? opts.transformSql(sql, m) : sql);
      await client.query('DELETE FROM schema_migrations WHERE version = $1', [m.version]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Rollback of ${m.name} failed: ${(err as Error).message}`, { cause: err });
    }
    return m.name;
  });
}

export async function migrationStatus(client: pg.PoolClient, dir?: string) {
  await ensureTable(client);
  const done = await applied(client);
  return listMigrations(dir).map((m) => ({ name: m.name, applied: done.has(m.version) }));
}
