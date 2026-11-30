/**
 * Privacy-preserving actor identity for analytics.
 *
 * Search/product events never store a user id. Instead:
 *   actor_hash = HMAC-SHA256(ANALYTICS_HASH_SECRET, "u:<userId>" | "s:<anonymous session id>")
 * This lets the Demand Intelligence module count UNIQUE searchers, while the database
 * alone cannot link an event back to a person.
 *
 * Anonymous visitors get a random `tk_sid` cookie (httpOnly, scoped to /api).
 */
import type { Request, Response } from 'express';
import { env } from '../config/env.js';
import { hmacHex, randomToken } from './crypto.js';
import { verifyAccessToken } from './jwt.js';

const SID_COOKIE = 'tk_sid';

/** Reads the user from a Bearer token if present and valid; never throws. */
export function optionalUserId(req: Request): string | null {
  if (req.auth) return req.auth.userId;
  const header = req.get('authorization');
  if (!header?.startsWith('Bearer ')) return null;
  try {
    return verifyAccessToken(header.slice(7).trim()).userId;
  } catch {
    return null;
  }
}

/**
 * Hashes this request may legitimately claim as its own: the signed-in user's and this browser's
 * anonymous session (a search made before signing in still counts). Never sets a cookie.
 */
export function ownActorHashes(req: Request, userId: string): string[] {
  const out = [hmacHex(env.ANALYTICS_HASH_SECRET, `u:${userId}`)];
  const sid = req.cookies?.[SID_COOKIE];
  if (typeof sid === 'string' && /^[\w-]{20,64}$/.test(sid)) out.push(hmacHex(env.ANALYTICS_HASH_SECRET, `s:${sid}`));
  return out;
}

export function actorHash(req: Request, res: Response): string {
  const userId = optionalUserId(req);
  if (userId) return hmacHex(env.ANALYTICS_HASH_SECRET, `u:${userId}`);
  let sid = req.cookies?.[SID_COOKIE];
  if (typeof sid !== 'string' || !/^[\w-]{20,64}$/.test(sid)) {
    sid = randomToken(18);
    res.cookie(SID_COOKIE, sid, {
      httpOnly: true,
      secure: env.cookieSecure,
      sameSite: 'lax',
      path: '/api',
      maxAge: 365 * 86_400_000,
    });
  }
  return hmacHex(env.ANALYTICS_HASH_SECRET, `s:${sid}`);
}
