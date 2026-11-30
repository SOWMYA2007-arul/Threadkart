/**
 * Client for the Python AI service. The service is internal: it binds to localhost and trusts only
 * requests carrying AI_SERVICE_TOKEN. Every failure (not configured, down, timeout, 5xx) becomes a
 * single AI_UNAVAILABLE error so the UI can fall back gracefully.
 */
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { AppError } from './errors.js';

export const aiUnavailable = (cause?: unknown, message = 'Photo search is temporarily unavailable. Try a text search or browse by colour.') =>
  new AppError(503, 'AI_UNAVAILABLE', message, [], { cause });

export async function aiRequest<T>(path: string, init: { method?: 'GET' | 'POST'; body?: FormData; json?: unknown; timeoutMs?: number; unavailableMessage?: string } = {}): Promise<T> {
  if (!env.aiServiceToken) throw aiUnavailable('AI_SERVICE_TOKEN not configured', init.unavailableMessage);
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(new URL(path, env.AI_SERVICE_URL), {
      method: init.method ?? (init.body || init.json !== undefined ? 'POST' : 'GET'),
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      headers: { 'X-Service-Token': env.aiServiceToken, Accept: 'application/json', ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(init.timeoutMs ?? env.AI_TIMEOUT_MS),
      redirect: 'error',
    });
  } catch (err) {
    logger.warn({ err: (err as Error).message, path }, 'AI service unreachable');
    throw aiUnavailable(err, init.unavailableMessage);
  }
  if ((res.status === 400 || res.status === 413) && init.body) {
    // The service could not decode an image our own checks accepted (e.g. truncated file).
    throw new AppError(400, 'VALIDATION_ERROR', 'We could not read that image. Try a different photo.');
  }
  if (!res.ok) {
    logger.error({ status: res.status, path, ms: Date.now() - started }, 'AI service error');
    throw aiUnavailable(`HTTP ${res.status}`, init.unavailableMessage);
  }
  return (await res.json()) as T;
}
