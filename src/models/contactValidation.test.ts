import { describe, expect, it } from '@jest/globals';

import cases from '../../supabase/tests/emergency-contact-cases.json';
import { validateEmergencyContact } from './validation';

// The same examples are sent to the database by supabase/tests/run-integration-tests.mjs,
// so the app and the server must agree on every one of them.
describe('emergency contact rules shared with the database (FR02)', () => {
  it.each(cases)('$name / "$phone" -> valid: $valid', ({ name, phone, valid }) => {
    const problems = validateEmergencyContact({ name, phone });
    expect(problems.name === null && problems.phone === null).toBe(valid);
  });
});
