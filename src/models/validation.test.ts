import { describe, expect, it } from '@jest/globals';

import { todayIsoDate } from './dates';
import {
  toOptionalText,
  validateDateOfBirth,
  validateEmail,
  validateEmergencyContact,
  validateNewPassword,
  validateProfileName,
} from './validation';

// Tomorrow's date as YYYY-MM-DD, so the "future" test works on any day.
function tomorrowIsoDate(): string {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

describe('validateDateOfBirth (FR01)', () => {
  it('rejects a birth date in the future', () => {
    expect(validateDateOfBirth(tomorrowIsoDate())).toBe('The date of birth cannot be in the future.');
  });

  it('accepts today and real past dates', () => {
    expect(validateDateOfBirth(todayIsoDate())).toBeNull();
    expect(validateDateOfBirth('1962-04-18')).toBeNull();
    expect(validateDateOfBirth('2024-02-29')).toBeNull();
  });

  it('rejects missing, impossible and badly written dates', () => {
    expect(validateDateOfBirth('')).toBe('Enter the date of birth.');
    expect(validateDateOfBirth('2023-02-29')).not.toBeNull();
    expect(validateDateOfBirth('18/04/1962')).not.toBeNull();
    expect(validateDateOfBirth('1899-12-31')).not.toBeNull();
  });
});

describe('validateProfileName (FR01)', () => {
  it('requires a name of at most 80 characters', () => {
    expect(validateProfileName('   ')).toBe('Enter a name.');
    expect(validateProfileName('Sara Hassan')).toBeNull();
    expect(validateProfileName('a'.repeat(81))).not.toBeNull();
  });
});

describe('emergency contacts (FR02)', () => {
  it('needs both a name and a valid telephone number', () => {
    expect(validateEmergencyContact({ name: 'Mona', phone: '+20 100 555 0101' })).toEqual({ name: null, phone: null });
    const missing = validateEmergencyContact({ name: ' ', phone: '' });
    expect(missing.name).not.toBeNull();
    expect(missing.phone).not.toBeNull();
    expect(validateEmergencyContact({ name: 'Mona', phone: '123' }).phone).not.toBeNull();
    expect(validateEmergencyContact({ name: 'Mona', phone: 'call me' }).phone).not.toBeNull();
  });
});

describe('toOptionalText (FR02)', () => {
  it('saves blank text as null ("not recorded"), never as "none"', () => {
    expect(toOptionalText('')).toBeNull();
    expect(toOptionalText('   ')).toBeNull();
    expect(toOptionalText('  Penicillin ')).toBe('Penicillin');
  });
});

describe('account details', () => {
  it('checks the email format and the 6-character password minimum', () => {
    expect(validateEmail('daniel@')).not.toBeNull();
    expect(validateEmail('daniel@example.com')).toBeNull();
    expect(validateNewPassword('abc12')).not.toBeNull();
    expect(validateNewPassword('abc123')).toBeNull();
  });
});
