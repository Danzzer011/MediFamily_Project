import { describe, expect, it } from '@jest/globals';

import { validateDuration, validateSeverity, validateSymptomForm, type SymptomFormValues } from './symptomValidation';

const NOW = new Date('2026-12-07T12:00:00.000Z');
const VALID: SymptomFormValues = { name: ' Headache ', severity: 6, date: '2026-12-06', time: '09:30', duration: '45', notes: '  ', bodyArea: 'head' };

describe('validateSeverity (FR10)', () => {
  it('accepts whole numbers from 1 to 10', () => {
    expect(validateSeverity(1)).toBeNull();
    expect(validateSeverity(10)).toBeNull();
  });

  it('rejects a missing, out of range or decimal severity', () => {
    for (const value of [null, 0, 11, 5.5]) expect(validateSeverity(value)).not.toBeNull();
  });
});

describe('validateDuration (FR10)', () => {
  it('accepts zero and whole minutes', () => {
    expect(validateDuration('0')).toBeNull();
    expect(validateDuration('90')).toBeNull();
  });

  it('rejects empty, negative, decimal and too long durations', () => {
    for (const value of ['', '-5', '1.5', 'abc', '44641']) expect(validateDuration(value)).not.toBeNull();
  });
});

describe('validateSymptomForm (FR10)', () => {
  it('trims the text and saves blank notes as null', () => {
    const result = validateSymptomForm(VALID, 'UTC', NOW);
    expect(result.input).toEqual({
      name: 'Headache',
      severity: 6,
      startedAt: '2026-12-06T09:30:00.000Z',
      durationMinutes: 45,
      notes: null,
      bodyArea: 'head',
    });
  });

  it('reports every wrong field at once', () => {
    const result = validateSymptomForm({ name: '', severity: null, date: '2026-02-30', time: '25:00', duration: '', notes: '', bodyArea: null }, 'UTC', NOW);
    expect(Object.keys(result.errors ?? {}).sort()).toEqual(['date', 'duration', 'name', 'severity', 'time']);
  });

  it('rejects a time in the future, read in the profile time zone', () => {
    // 13:00 in Cairo (UTC+2 in December) is 11:00 UTC, which is before NOW; 15:00 is after it.
    expect(validateSymptomForm({ ...VALID, date: '2026-12-07', time: '13:00' }, 'Africa/Cairo', NOW).errors).toBeNull();
    expect(validateSymptomForm({ ...VALID, date: '2026-12-07', time: '15:00' }, 'Africa/Cairo', NOW).errors?.date).toBeDefined();
  });
});
