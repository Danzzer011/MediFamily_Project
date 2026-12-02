import { describe, expect, it } from '@jest/globals';

import { AppError } from './errors';
import { isProfileAccessLost, PROFILE_ACCESS_LOST_MESSAGE, profileErrorMessage } from './profileAccess';

// A member whose access was removed (or whose profile was deleted) gets 'not_found' from the
// backend. Profile pages must say that access was lost, not that "this item no longer exists".
describe('profile access lost', () => {
  it('treats not_found as lost access, with a clear message', () => {
    const error = new AppError('not_found');
    expect(isProfileAccessLost(error)).toBe(true);
    expect(profileErrorMessage(error)).toBe(PROFILE_ACCESS_LOST_MESSAGE);
  });

  it('keeps the normal message for other errors', () => {
    expect(isProfileAccessLost(new AppError('stale_record'))).toBe(false);
    expect(profileErrorMessage(new AppError('offline'))).toBe('An internet connection is required to save changes.');
    expect(profileErrorMessage(new AppError('validation', 'Enter a name.'))).toBe('Enter a name.');
  });

  it('handles errors that are not AppErrors', () => {
    expect(isProfileAccessLost(new Error('boom'))).toBe(false);
    expect(profileErrorMessage(new Error('boom'))).toBe('Something went wrong. Please try again.');
  });
});
