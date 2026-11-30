import type { ApiErrorCode } from '@threadkart/shared';

/** An expected, client-facing error. Anything else becomes a generic 500. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: { path: string; message: string }[],
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'AppError';
  }
}

export const errors = {
  unauthenticated: (msg = 'Please sign in to continue') => new AppError(401, 'UNAUTHENTICATED', msg),
  tokenExpired: () => new AppError(401, 'TOKEN_EXPIRED', 'Your session has expired'),
  invalidCredentials: () => new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password'),
  suspended: () => new AppError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended. Contact support.'),
  refreshInvalid: () => new AppError(401, 'REFRESH_INVALID', 'Your session has ended. Please sign in again.'),
  refreshReused: () =>
    new AppError(401, 'REFRESH_REUSED', 'For your security, all sessions were signed out. Please sign in again.'),
  csrf: () => new AppError(403, 'CSRF_FAILED', 'Request could not be verified. Refresh the page and try again.'),
  forbidden: (msg = 'You do not have access to this resource') => new AppError(403, 'FORBIDDEN', msg),
  notFound: (msg = 'Not found') => new AppError(404, 'NOT_FOUND', msg),
  emailTaken: () => new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists'),
  gstinTaken: () => new AppError(409, 'GSTIN_TAKEN', 'This GSTIN is already registered to a seller'),
  tokenInvalid: () => new AppError(400, 'TOKEN_INVALID', 'This link is invalid or has expired'),
};
