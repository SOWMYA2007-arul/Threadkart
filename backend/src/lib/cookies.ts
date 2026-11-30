import type { CookieOptions, Response } from 'express';
import { CSRF_COOKIE } from '@threadkart/shared';
import { env } from '../config/env.js';
import { randomToken } from './crypto.js';

export const REFRESH_COOKIE = 'tk_rt';
const REFRESH_PATH = '/api/v1/auth'; // the browser sends the refresh cookie ONLY to auth endpoints

const refreshOptions = (): CookieOptions => ({
  httpOnly: true, // JavaScript can never read it (XSS can't steal it)
  secure: env.cookieSecure,
  sameSite: 'strict', // not sent on cross-site requests (first CSRF layer)
  path: REFRESH_PATH,
  maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
});

const csrfOptions = (): CookieOptions => ({
  httpOnly: false, // the SPA must read it and echo it in the X-CSRF-Token header
  secure: env.cookieSecure,
  sameSite: 'strict',
  path: '/',
  maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
});

/** Sets the rotated refresh token and a fresh CSRF token (double-submit pattern). */
export function setSessionCookies(res: Response, refreshToken: string): void {
  res.cookie(REFRESH_COOKIE, refreshToken, refreshOptions());
  res.cookie(CSRF_COOKIE, randomToken(24), csrfOptions());
}

export function clearSessionCookies(res: Response): void {
  const { maxAge: _a, ...r } = refreshOptions();
  const { maxAge: _b, ...c } = csrfOptions();
  res.clearCookie(REFRESH_COOKIE, r);
  res.clearCookie(CSRF_COOKIE, c);
}
