import { toAppError } from '../../models/errors';

/**
 * Loaded list data tagged with the profile it belongs to. A ViewModel only exposes it while it
 * matches the profile on screen, so a late answer for a previously selected profile can never be
 * shown under the newly selected one.
 */
export type ProfileListState<T> = {
  profileId: string;
  profileName: string;
  items: T[];
  /** Nothing usable could be loaded (first load failed or access was lost). */
  loadError: string;
  /** A later refresh failed (e.g. offline); `items` still holds the last loaded list. */
  refreshError: string;
};

export function loadedState<T>(profileId: string, profileName: string, items: T[]): ProfileListState<T> {
  return { profileId, profileName, items, loadError: '', refreshError: '' };
}

/**
 * The state after a failed load. Losing access (not found / not allowed) always clears the
 * list. Any other failure keeps an already loaded list and explains it may be out of date.
 */
export function failedState<T>(previous: ProfileListState<T> | null, profileId: string, error: unknown): ProfileListState<T> {
  const appError = toAppError(error);
  const lostAccess = appError.code === 'not_found' || appError.code === 'not_allowed';
  const hasList = previous !== null && previous.profileId === profileId && previous.loadError === '';
  if (lostAccess || !hasList) {
    return { profileId, profileName: previous?.profileId === profileId ? previous.profileName : '', items: [], loadError: appError.message, refreshError: '' };
  }
  return { ...previous, refreshError: `Could not refresh. ${appError.message} What is shown may be out of date.` };
}

export function isAccessLoss(error: unknown): boolean {
  const code = toAppError(error).code;
  return code === 'not_found' || code === 'not_allowed';
}
