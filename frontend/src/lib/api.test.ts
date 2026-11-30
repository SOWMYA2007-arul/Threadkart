import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, refreshSession, tokenStore } from './api';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const session = (token: string) => ({ accessToken: token, expiresIn: 900, user: { id: 'u1', role: 'CUSTOMER' } });

describe('api client', () => {
  beforeEach(() => {
    document.cookie = 'tk_csrf=csrf123; path=/';
    tokenStore.set('old-token');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.cookie = 'tk_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  });

  it('refreshes once on TOKEN_EXPIRED and retries with the new token', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(401, { error: { code: 'TOKEN_EXPIRED', message: 'expired' } }))
      .mockResolvedValueOnce(json(200, session('new-token')))
      .mockResolvedValueOnce(json(200, { ok: true }));

    await expect(api('/users/me')).resolves.toEqual({ ok: true });

    const [, refreshCall, retryCall] = fetchMock.mock.calls;
    expect(refreshCall![0]).toBe('/api/v1/auth/refresh');
    expect((refreshCall![1]!.headers as Record<string, string>)['x-csrf-token']).toBe('csrf123');
    expect((retryCall![1]!.headers as Record<string, string>).Authorization).toBe('Bearer new-token');
    expect(tokenStore.get()).toBe('new-token');
  });

  it('shares one refresh between concurrent callers', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json(200, session('t2')));
    await Promise.all([refreshSession(), refreshSession(), refreshSession()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces server errors as ApiError with code and field details', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      json(400, { error: { code: 'VALIDATION_ERROR', message: 'bad', details: [{ path: 'email', message: 'Enter a valid email address' }] } }),
    );
    const err = await api('/auth/login', { method: 'POST', body: {}, auth: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: 'VALIDATION_ERROR', details: [{ path: 'email' }] });
  });

  it('does not loop when refresh fails', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(401, { error: { code: 'TOKEN_EXPIRED', message: 'expired' } }))
      .mockResolvedValueOnce(json(401, { error: { code: 'REFRESH_INVALID', message: 'ended' } }));
    await expect(api('/users/me')).rejects.toMatchObject({ code: 'TOKEN_EXPIRED' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tokenStore.get()).toBeNull();
  });
});
