DROP INDEX IF EXISTS auth_sessions_family_idx;
ALTER TABLE auth_sessions
  DROP COLUMN IF EXISTS last_used_at,
  DROP COLUMN IF EXISTS revoke_reason,
  DROP COLUMN IF EXISTS replaced_by,
  DROP COLUMN IF EXISTS family_id;
