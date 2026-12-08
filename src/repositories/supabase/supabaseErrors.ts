import { AppError, type AppErrorCode } from '../../models/errors';

// The shape shared by Supabase database, function and auth errors.
type SupabaseLikeError = { message?: string; code?: string; status?: number; name?: string };

const SERVER_CODES: AppErrorCode[] = ['stale_record', 'not_allowed', 'not_found'];

// Postgres "invalid input" errors: bad uuid/number/date text, value out of range, text too long.
const INVALID_INPUT_CODES = ['22P02', '22007', '22008', '22003', '22001', '22023'];

// The login expired or is gone: Supabase Auth codes, and the API's "JWT expired" answers.
const EXPIRED_AUTH_CODES = ['session_expired', 'session_not_found', 'refresh_token_not_found', 'refresh_token_already_used', 'bad_jwt', 'PGRST301', 'PGRST303'];

export const SESSION_ENDED_MESSAGE = 'Your session has ended. Please log in again.';

// Postgres 57014 (query_canceled): the database stopped the request, usually because it ran into
// the statement timeout (for example while waiting for a row another request had locked). The
// request's changes are rolled back, the user is still logged in and online, so trying again is safe.
const QUERY_CANCELLED_CODE = '57014';
export const REQUEST_TIMED_OUT_MESSAGE = 'The server took too long and stopped this request. Nothing was changed. Please try again.';

// Turns any Supabase error into the AppError the ViewModels already understand, so every
// module shows the same messages. Used by all Supabase repositories.
export function toSupabaseAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const e = (error ?? {}) as SupabaseLikeError;
  const message = e.message ?? '';

  // our own server functions raise 'stale_record', 'not_allowed', 'not_found' or 'validation:<text>'
  if (SERVER_CODES.includes(message as AppErrorCode)) return new AppError(message as AppErrorCode);
  if (message.startsWith('validation:')) return new AppError('validation', message.slice('validation:'.length));

  // the database cancelled the statement (timeout): not a login problem and not a lost connection.
  // Decided by the Postgres code only, before the network and login checks.
  if (e.code === QUERY_CANCELLED_CODE) return new AppError('unknown', REQUEST_TIMED_OUT_MESSAGE);

  // no internet / server not reachable
  if (message.includes('Network request failed') || message.includes('Failed to fetch') || e.name === 'AuthRetryableFetchError') {
    return new AppError('offline');
  }

  // the login expired or was removed: the user has to log in again
  if (
    EXPIRED_AUTH_CODES.includes(e.code ?? '') ||
    e.name === 'AuthSessionMissingError' ||
    /jwt expired/i.test(message)
  ) {
    return new AppError('auth', SESSION_ENDED_MESSAGE);
  }

  // row-level security refused the change (Postgres 42501)
  if (e.code === '42501' || message.includes('row-level security')) return new AppError('not_allowed');

  // a linked record does not exist (any more), e.g. a record for a profile that was deleted
  if (e.code === '23503') return new AppError('not_found');

  // a database rule was broken, e.g. a check constraint (23514) or a duplicate (23505)
  if (e.code === '23514' || e.code === '23505' || e.code === '23502') return new AppError('validation');

  // a value the database could not read, e.g. a malformed id or date, or text that is too long
  if (INVALID_INPUT_CODES.includes(e.code ?? '')) return new AppError('validation');

  return new AppError('unknown');
}

// Unwraps a Supabase { data, error } result, throwing an AppError when there is an error.
export function unwrap<T>(result: { data: T; error: unknown }): T {
  if (result.error) throw toSupabaseAppError(result.error);
  return result.data;
}
