import { AppError } from '../../models/errors';

// Shown when the delete-profile Edge Function answers 503: the profile is already hidden from
// everyone, but some of its files could not be removed yet. Sending the same request again finishes
// the deletion. It is never repeated automatically: the user decides.
export const PROFILE_DELETION_INCOMPLETE_MESSAGE =
  'The profile is being deleted, but some of its files could not be removed yet. Please try again.';

type FunctionsErrorLike = { name?: unknown; context?: unknown };

// Reads the {"error": "<code>"} body of a non-2xx answer, if there is one.
async function errorCodeOf(context: unknown): Promise<{ status: number | null; code: string | null }> {
  if (!context || typeof context !== 'object') return { status: null, code: null };
  const response = context as { status?: unknown; json?: () => Promise<unknown> };
  const status = typeof response.status === 'number' ? response.status : null;
  try {
    const body = typeof response.json === 'function' ? await response.json() : null;
    const code = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
    return { status, code: typeof code === 'string' ? code : null };
  } catch {
    return { status, code: null };
  }
}

// The delete-profile Edge Function's answer -> the app's AppError (same codes as the RPCs).
export async function toProfileDeletionError(error: unknown): Promise<AppError> {
  if (error instanceof AppError) return error;
  const name = (error as FunctionsErrorLike | null)?.name;
  // the request never reached the function
  if (name === 'FunctionsFetchError') return new AppError('offline');
  if (name !== 'FunctionsHttpError') return new AppError('unknown');

  const { status, code } = await errorCodeOf((error as FunctionsErrorLike).context);
  switch (code ?? '') {
    case 'stale_record':
      return new AppError('stale_record');
    case 'not_allowed':
      return new AppError('not_allowed');
    case 'not_found':
      return new AppError('not_found');
    case 'validation':
      return new AppError('validation', 'This profile could not be deleted. Reload and try again.');
    case 'auth':
      return new AppError('auth', 'Your session has ended. Please log in again.');
    case 'deletion_incomplete':
      return new AppError('unknown', PROFILE_DELETION_INCOMPLETE_MESSAGE);
    default:
      if (status === 401) return new AppError('auth', 'Your session has ended. Please log in again.');
      if (status === 503) return new AppError('unknown', PROFILE_DELETION_INCOMPLETE_MESSAGE);
      return new AppError('unknown');
  }
}
