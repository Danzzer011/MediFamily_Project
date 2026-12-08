import { toAppError } from './errors';
import { profileErrorMessage } from './profileAccess';

export const PROFILE_CHANGED_BEFORE_DELETE_MESSAGE =
  'This profile was changed by someone else. The latest version has been loaded — check it, then confirm again.';

// What the profile page does when deleting the profile failed.
//   stale_record -> reload the profile, so the user confirms the latest version
//   anything else -> only show the message. In particular a deletion that stopped halfway
//   (the profile is already hidden) must not reload: the profile cannot be read any more, and the
//   user finishes the deletion by confirming again with the same version. Never retried automatically.
export function profileDeletionFailure(error: unknown): { message: string; reload: boolean } {
  const appError = toAppError(error);
  if (appError.code === 'stale_record') return { message: PROFILE_CHANGED_BEFORE_DELETE_MESSAGE, reload: true };
  return { message: profileErrorMessage(appError), reload: false };
}
