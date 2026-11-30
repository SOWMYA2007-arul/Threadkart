import jwt from 'jsonwebtoken';
import type { UserRole } from '@threadkart/shared';
import { env } from '../config/env.js';
import { errors } from './errors.js';

const ISSUER = 'threadkart-api';
const AUDIENCE = 'threadkart-web';

export interface AccessClaims {
  userId: string;
  role: UserRole;
  sessionId: string;
}

export function signAccessToken(claims: AccessClaims): string {
  return jwt.sign({ role: claims.role, sid: claims.sessionId }, env.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    subject: claims.userId,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: env.JWT_ACCESS_TTL_SECONDS,
  });
}

export function verifyAccessToken(token: string): AccessClaims {
  try {
    const p = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'], // pin the algorithm: never accept "none" or a swapped alg
      issuer: ISSUER,
      audience: AUDIENCE,
    }) as jwt.JwtPayload;
    if (typeof p.sub !== 'string' || typeof p.sid !== 'string' || typeof p.role !== 'string') {
      throw errors.unauthenticated();
    }
    return { userId: p.sub, role: p.role as UserRole, sessionId: p.sid };
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) throw errors.tokenExpired();
    throw errors.unauthenticated();
  }
}
