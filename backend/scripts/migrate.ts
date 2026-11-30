/**
 * Usage (from repo root):
 *   npm run db:migrate     apply all pending migrations
 *   npm run db:rollback    revert the most recent migration
 *   npm run db:status      list migrations and whether they are applied
 */
import { pool, closePool } from '../src/db/pool.js';
import { migrateDown, migrateUp, migrationStatus } from '../src/db/migrator.js';

const command = process.argv[2] ?? 'up';

async function main() {
  const client = await pool.connect();
  try {
    if (command === 'up') {
      const ran = await migrateUp(client);
      console.log(ran.length ? `Applied:\n  ${ran.join('\n  ')}` : 'Database is up to date.');
    } else if (command === 'down') {
      const reverted = await migrateDown(client);
      console.log(reverted ? `Reverted: ${reverted}` : 'Nothing to revert.');
    } else if (command === 'status') {
      for (const m of await migrationStatus(client)) {
        console.log(`${m.applied ? '[x]' : '[ ]'} ${m.name}`);
      }
    } else {
      console.error(`Unknown command "${command}". Use up | down | status.`);
      process.exitCode = 1;
    }
  } finally {
    client.release();
    await closePool();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
