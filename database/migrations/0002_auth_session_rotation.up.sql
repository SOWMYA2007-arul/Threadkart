-- 0002: refresh-token rotation with reuse detection.
-- Every login starts a token "family". Each refresh revokes the current
-- session and creates a new one in the same family (replaced_by links them).
-- If a revoked token is ever presented again, the whole family is revoked:
-- a stolen-and-replayed refresh token logs the attacker (and the victim) out.

ALTER TABLE auth_sessions
  ADD COLUMN family_id      UUID,
  ADD COLUMN replaced_by    UUID REFERENCES auth_sessions(id) ON DELETE SET NULL,
  ADD COLUMN revoke_reason  VARCHAR(30),   -- ROTATED, LOGOUT, REUSE_DETECTED, PASSWORD_CHANGED, ADMIN
  ADD COLUMN last_used_at   TIMESTAMPTZ;

UPDATE auth_sessions SET family_id = id WHERE family_id IS NULL;
ALTER TABLE auth_sessions ALTER COLUMN family_id SET NOT NULL;

CREATE INDEX auth_sessions_family_idx ON auth_sessions (family_id) WHERE revoked_at IS NULL;
