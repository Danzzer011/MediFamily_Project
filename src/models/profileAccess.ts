import { toAppError } from './errors';

// Shown when a profile page can no longer load or save the profile. The backend answers
// 'not_found' both when the profile was deleted and when the user's access was removed
// (so it never reveals which), so the message covers both.
export const PROFILE_ACCESS_LOST_MESSAGE =
  'You no longer have access to this profile. It may have been deleted, or the creator removed your access.';

// True when the error means this profile is gone for the signed-in user.
export function isProfileAccessLost(error: unknown): boolean {
  return toAppError(error).code === 'not_found';
}

// The message a profile page shows for an error: the access message for a lost profile,
// otherwise the normal message for that error.
export function profileErrorMessage(error: unknown): string {
  return isProfileAccessLost(error) ? PROFILE_ACCESS_LOST_MESSAGE : toAppError(error).message;
}
