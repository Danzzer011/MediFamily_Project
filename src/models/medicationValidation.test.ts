import { describe, expect, test } from '@jest/globals';

import { medicationInputProblem, validateMedicationForm, type MedicationFormValues } from './medicationValidation';

// Synthetic medication data only.
const valid: MedicationFormValues = {
  name: 'Synthetic Med A 10 mg',
  dosage: '1 tablet after breakfast',
  times: ['08:00'],
  startDate: '2026-11-01',
  endDate: '',
};

function errorsFor(changes: Partial<MedicationFormValues>) {
  const result = validateMedicationForm({ ...valid, ...changes });
  if (result.ok) throw new Error('expected the form to be rejected');
  return result.errors;
}

describe('FR03 medication validation', () => {
  test('a valid open-ended treatment (no end date) is accepted and saved with a null end date', () => {
    const result = validateMedicationForm(valid);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.input.treatmentEnd).toBeNull();
  });

  test('text is trimmed and times are normalised and sorted', () => {
    const result = validateMedicationForm({ ...valid, name: '  Synthetic Med B  ', times: ['20:30', '8:5'] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.input.name).toBe('Synthetic Med B');
      expect(result.input.reminderTimes).toEqual(['08:05', '20:30']);
    }
  });

  const blanks: [string, Partial<MedicationFormValues>, 'name' | 'dosage' | 'startDate'][] = [
    ['blank name', { name: '   ' }, 'name'],
    ['blank dosage', { dosage: '\n ' }, 'dosage'],
    ['blank start date', { startDate: '' }, 'startDate'],
  ];
  test.each(blanks)('rejects a %s after trimming', (_label, changes, field) => {
    expect(errorsFor(changes)[field]).not.toBe('');
  });

  test.each(['2026-02-30', '2026-13-01', '2026-11-1', '01/11/2026', '0202-11-01', 'tomorrow'])(
    'rejects the invalid start date %p',
    (startDate) => {
      expect(errorsFor({ startDate }).startDate).not.toBe('');
    },
  );

  test.each(['24:00', '08:60', '8', '0800', '8am', '-1:00', ''])('rejects the invalid reminder time %p', (time) => {
    expect(errorsFor({ times: [time] }).times[0]).not.toBe('');
  });

  test('rejects duplicate reminder times, including the same time written differently', () => {
    const errors = errorsFor({ times: ['08:00', '8:00', '20:00'] });
    expect(errors.times).toEqual(['', 'This time is already in the list.', '']);
  });

  test('rejects a medication without any reminder time', () => {
    expect(errorsFor({ times: [] }).timesList).toBe('Add at least one daily reminder time.');
  });

  test('rejects a reversed date range', () => {
    expect(errorsFor({ startDate: '2026-11-10', endDate: '2026-11-09' }).endDate).toBe(
      'The end date cannot be before the start date.',
    );
  });

  test('accepts a one-day treatment (end date equal to start date)', () => {
    expect(validateMedicationForm({ ...valid, startDate: '2026-11-10', endDate: '2026-11-10' }).ok).toBe(true);
  });

  test('rejects an invalid end date such as 31 November', () => {
    expect(errorsFor({ endDate: '2026-11-31' }).endDate).not.toBe('');
  });

  test('the repository-side check rejects input that bypassed the form', () => {
    expect(
      medicationInputProblem({
        name: 'Synthetic Med C',
        dosageInstructions: '1 tablet',
        reminderTimes: ['08:00', '08:00'],
        treatmentStart: '2026-11-01',
        treatmentEnd: null,
      }),
    ).toBe('This time is already in the list.');
    expect(
      medicationInputProblem({
        name: 'Synthetic Med C',
        dosageInstructions: '1 tablet',
        reminderTimes: ['08:00'],
        treatmentStart: '2026-11-01',
        treatmentEnd: null,
      }),
    ).toBeNull();
  });
});
