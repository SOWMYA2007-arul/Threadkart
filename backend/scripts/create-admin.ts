/**
 * Creates (or promotes) an administrator. Admins cannot self-register through the API.
 *
 * PowerShell:
 *   $env:ADMIN_EMAIL="admin@threadkart.local"; $env:ADMIN_PASSWORD="<strong password>"; $env:ADMIN_NAME="Platform Admin"
 *   npm run create-admin
 */
import { emailSchema, fullNameSchema, passwordSchema } from '@threadkart/shared';
import { closePool } from '../src/db/pool.js';
import { withTransaction } from '../src/db/tx.js';
import { writeAudit } from '../src/lib/audit.js';
import { hashPassword } from '../src/lib/password.js';

async function main() {
  const email = emailSchema.parse(process.env.ADMIN_EMAIL);
  const password = passwordSchema.parse(process.env.ADMIN_PASSWORD);
  const fullName = fullNameSchema.parse(process.env.ADMIN_NAME ?? 'Platform Admin');
  const hash = await hashPassword(password);

  const result = await withTransaction(async (db) => {
    const { rows } = await db.query<{ id: string; inserted: boolean }>(
      `INSERT INTO users (email, password_hash, role, full_name, email_verified_at)
       VALUES ($1, $2, 'ADMIN', $3, now())
       ON CONFLICT (email) DO UPDATE
         SET role = 'ADMIN', password_hash = EXCLUDED.password_hash, status = 'ACTIVE'
       RETURNING id, (xmax = 0) AS inserted`,
      [email, hash, fullName],
    );
    const row = rows[0]!;
    await writeAudit(db, {
      actorUserId: null,
      actorRole: null,
      action: row.inserted ? 'ADMIN_CREATED' : 'ADMIN_PROMOTED',
      entityType: 'user',
      entityId: row.id,
      after: { email, via: 'create-admin script' },
    });
    return row;
  });
  console.log(`${result.inserted ? 'Created' : 'Updated'} admin ${email} (${result.id})`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
