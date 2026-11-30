import argon2 from 'argon2';

/**
 * Argon2id with OWASP-recommended baseline parameters (19 MiB memory, 2 iterations).
 * Parameters are encoded in the hash itself, so they can be raised later and
 * old hashes keep verifying; `needsRehash` tells us when to upgrade on login.
 */
const OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (plain: string) => argon2.hash(plain, OPTIONS);

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

export const needsRehash = (hash: string) => argon2.needsRehash(hash, OPTIONS);

/**
 * Verified against when the email doesn't exist, so "unknown email" and
 * "wrong password" take the same time (prevents account enumeration by timing).
 */
let dummyHash: Promise<string> | null = null;
export const getDummyHash = () => (dummyHash ??= hashPassword('threadkart-dummy-password-0'));
