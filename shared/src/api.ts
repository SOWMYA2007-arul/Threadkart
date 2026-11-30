/** Every API error uses this envelope so the frontend can handle them uniformly. */
export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: { path: string; message: string }[];
    requestId?: string;
  };
}

export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'AI_UNAVAILABLE'
  | 'UNAUTHENTICATED'
  | 'TOKEN_EXPIRED'
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_SUSPENDED'
  | 'REFRESH_INVALID'
  | 'REFRESH_REUSED'
  | 'CSRF_FAILED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'EMAIL_TAKEN'
  | 'GSTIN_TAKEN'
  | 'TOKEN_INVALID'
  | 'RATE_LIMITED'
  | 'EMAIL_NOT_VERIFIED'
  | 'CART_INVALID'
  | 'OUT_OF_STOCK'
  | 'COUPON_INVALID'
  | 'PAYMENT_INVALID'
  | 'PAYMENT_EXPIRED'
  | 'ORDER_NOT_CANCELLABLE'
  | 'NOT_ELIGIBLE'
  | 'PAYMENT_PROVIDER_ERROR'
  | 'INTERNAL_ERROR';

export const CSRF_HEADER = 'x-csrf-token';
export const CSRF_COOKIE = 'tk_csrf';
