import { cpSync, mkdtempSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.js';
import { listMigrations, migrateUp, migrationStatus, MIGRATIONS_DIR } from '../src/db/migrator.js';

describe('migration runner', () => {
  it('has applied every migration and all have down scripts', async () => {
    const client = await pool.connect();
    try {
      const status = await migrationStatus(client);
      expect(status.length).toBeGreaterThanOrEqual(2);
      expect(status.every((m) => m.applied)).toBe(true);
    } finally {
      client.release();
    }
    expect(listMigrations().every((m) => m.downPath !== null)).toBe(true);
  });

  it('refuses to run when an applied migration file was edited', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tk-mig-'));
    cpSync(MIGRATIONS_DIR, dir, { recursive: true });
    appendFileSync(join(dir, '0002_auth_session_rotation.up.sql'), '\n-- sneaky edit\n');
    const client = await pool.connect();
    try {
      await expect(migrateUp(client, { dir })).rejects.toThrow(/modified after being applied/);
    } finally {
      client.release();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
