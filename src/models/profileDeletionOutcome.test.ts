import { describe, expect, it } from '@jest/globals';

import { PROFILE_DELETION_INCOMPLETE_MESSAGE } from '../repositories/supabase/profileDeletionErrors';
import { AppError } from './errors';
import { PROFILE_ACCESS_LOST_MESSAGE } from './profileAccess';
import { PROFILE_CHANGED_BEFORE_DELETE_MESSAGE, profileDeletionFailure } from './profileDeletionOutcome';

describe('profileDeletionFailure', () => {
  it('reloads the profile when it was changed by someone else', () => {
    expect(profileDeletionFailure(new AppError('stale_record'))).toEqual({ message: PROFILE_CHANGED_BEFORE_DELETE_MESSAGE, reload: true });
  });

  it('a deletion that stopped halfway (503) asks to try again and does not reload the hidden profile', () => {
    const result = profileDeletionFailure(new AppError('unknown', PROFILE_DELETION_INCOMPLETE_MESSAGE));
    expect(result).toEqual({ message: PROFILE_DELETION_INCOMPLETE_MESSAGE, reload: false });
    expect(result.message).toMatch(/try again/i);
  });

  it('shows the access message when the profile is gone, without reloading', () => {
    expect(profileDeletionFailure(new AppError('not_found'))).toEqual({ message: PROFILE_ACCESS_LOST_MESSAGE, reload: false });
  });

  it('shows the normal message for other errors', () => {
    expect(profileDeletionFailure(new AppError('offline'))).toEqual({ message: new AppError('offline').message, reload: false });
    expect(profileDeletionFailure(new AppError('not_allowed')).reload).toBe(false);
  });
});
