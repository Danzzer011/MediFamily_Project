import { AppError, type AppErrorCode } from '../../models/errors';

// The shape shared by Supabase database, function and auth errors.
type SupabaseLikeError = { message?: string; code?: string; status?: number; name?: string };

const SERVER_CODES: AppErrorCode[] = ['stale_record', 'not_allowed', 'not_found'];

// Turns any Supabase error into the AppError the ViewModels already understand, so every
// module shows the same messages. Used by all Supabase repositories.
export function toSupabaseAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const e = (error ?? {}) as SupabaseLikeError;
  const message = e.message ?? '';

  // our own server functions raise 'stale_record', 'not_allowed', 'not_found' or 'validation:<text>'
  if (SERVER_CODES.includes(message as AppErrorCode)) return new AppError(message as AppErrorCode);
  if (message.startsWith('validation:')) return new AppError('validation', message.slice('validation:'.length));

  // no internet / server not reachable
  if (message.includes('Network request failed') || message.includes('Failed to fetch') || e.name === 'AuthRetryableFetchError') {
    return new AppError('offline');
  }

  // row-level security refused the change (Postgres 42501)
  if (e.code === '42501' || message.includes('row-level security')) return new AppError('not_allowed');

  // a database rule was broken, e.g. a check constraint (23514) or a duplicate (23505)
  if (e.code === '23514' || e.code === '23505' || e.code === '23502') return new AppError('validation');

  return new AppError('unknown');
}

// Unwraps a Supabase { data, error } result, throwing an AppError when there is an error.
export function unwrap<T>(result: { data: T; error: unknown }): T {
  if (result.error) throw toSupabaseAppError(result.error);
  return result.data;
}
