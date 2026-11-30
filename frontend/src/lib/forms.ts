import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { ApiError } from './api';

/**
 * Maps a server validation error onto react-hook-form fields.
 * Returns the message to show in a form-level alert (or null if every issue was mapped).
 */
export function applyServerErrors<T extends FieldValues>(err: unknown, setError: UseFormSetError<T>, fields: readonly string[]): string | null {
  if (!(err instanceof ApiError)) return 'Something went wrong. Please try again.';
  let unmapped = err.details.length === 0;
  for (const d of err.details) {
    if (fields.includes(d.path)) setError(d.path as Path<T>, { type: 'server', message: d.message });
    else unmapped = true;
  }
  if (err.code === 'EMAIL_TAKEN' && fields.includes('email')) {
    setError('email' as Path<T>, { type: 'server', message: err.message });
    return null;
  }
  if (err.code === 'GSTIN_TAKEN' && fields.includes('gstin')) {
    setError('gstin' as Path<T>, { type: 'server', message: err.message });
    return null;
  }
  return unmapped ? err.message : null;
}
