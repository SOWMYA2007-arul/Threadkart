/**
 * Typed fetch wrapper for the ThreadKart API.
 *
 * - The access token lives only in memory (this module), never in localStorage.
 * - On an expired/invalid access token the client refreshes ONCE and retries.
 * - Refreshes are single-flight within a tab and serialised across tabs with the
 *   Web Locks API, so two tabs can't present the same refresh token at the same moment
 *   (which the server would treat as token theft and sign the user out everywhere).
 */
import { CSRF_COOKIE, CSRF_HEADER, type ApiErrorBody, type ApiErrorCode, type AuthResponse } from '@threadkart/shared';

const BASE = '/api/v1';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details: { path: string; message: string }[] = [],
    public readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let accessToken: string | null = null;
let onSessionChange: ((s: AuthResponse | null) => void) | null = null;

export const tokenStore = {
  get: () => accessToken,
  set: (t: string | null) => {
    accessToken = t;
  },
};

/** The AuthProvider subscribes so a refresh anywhere updates the signed-in user everywhere. */
export function setSessionListener(fn: ((s: AuthResponse | null) => void) | null) {
  onSessionChange = fn;
}

export function readCookie(name: string): string | null {
  const match = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

export const hasSessionHint = () => readCookie(CSRF_COOKIE) !== null;

async function toApiError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as ApiErrorBody;
    return new ApiError(res.status, body.error.code, body.error.message, body.error.details, body.error.requestId);
  } catch {
    return new ApiError(res.status, 'INTERNAL_ERROR', 'Unexpected response from the server');
  }
}

let inflightRefresh: Promise<AuthResponse | null> | null = null;

async function doRefresh(): Promise<AuthResponse | null> {
  const run = async () => {
    const csrf = readCookie(CSRF_COOKIE);
    if (!csrf) return null;
    const res = await fetch(`${BASE}/auth/refresh`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { [CSRF_HEADER]: csrf },
    });
    if (!res.ok) return null;
    return (await res.json()) as AuthResponse;
  };
  const session =
    typeof navigator !== 'undefined' && 'locks' in navigator
      ? await navigator.locks.request('threadkart-refresh', run)
      : await run();
  tokenStore.set(session?.accessToken ?? null);
  onSessionChange?.(session);
  return session;
}

/** Single-flight: concurrent callers share one refresh request. */
export function refreshSession(): Promise<AuthResponse | null> {
  inflightRefresh ??= doRefresh().finally(() => {
    inflightRefresh = null;
  });
  return inflightRefresh;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Send the access token (default true). */
  auth?: boolean;
  /** Add the CSRF header (only needed for cookie-authenticated auth endpoints). */
  csrf?: boolean;
  signal?: AbortSignal;
}

export async function api<T>(path: string, opts: RequestOptions = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const token = tokenStore.get();
  if (opts.auth !== false && token) headers.Authorization = `Bearer ${token}`;
  if (opts.csrf) {
    const csrf = readCookie(CSRF_COOKIE);
    if (csrf) headers[CSRF_HEADER] = csrf;
  }

  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      credentials: 'same-origin',
      signal: opts.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(0, 'INTERNAL_ERROR', 'Cannot reach ThreadKart right now. Check your connection.');
  }

  if (res.status === 401 && opts.auth !== false && token && !retried) {
    const err = await toApiError(res);
    if (err.code === 'TOKEN_EXPIRED' || err.code === 'UNAUTHENTICATED') {
      const session = await refreshSession();
      if (session) return api<T>(path, opts, true);
    }
    throw err;
  }

  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** Multipart upload (photos, verification documents). Same auth + single refresh-retry as `api`. */
export async function apiUpload<T>(path: string, form: FormData, retried = false): Promise<T> {
  const token = tokenStore.get();
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'INTERNAL_ERROR', 'Cannot reach ThreadKart right now. Check your connection.');
  }
  if (res.status === 401 && token && !retried && (await refreshSession())) return apiUpload<T>(path, form, true);
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as T;
}
