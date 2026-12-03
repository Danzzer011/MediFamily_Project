import { describe, expect, it } from '@jest/globals';

import { isProfileDeletionPermanent } from './dataSource';

// Supabase deletion is only step 1 until Storage cleanup exists, so the delete dialog
// must not promise permanent removal in that mode (review round 3, point 4).
describe('isProfileDeletionPermanent', () => {
  it('is permanent with demo data', () => {
    expect(isProfileDeletionPermanent('demo')).toBe(true);
  });

  it('is not presented as permanent with Supabase yet', () => {
    expect(isProfileDeletionPermanent('supabase')).toBe(false);
  });
});
