import { describe, expect, it } from '@jest/globals';

import { validateMeasurementInput, type MeasurementInput } from './Measurement';

const AT = '2026-12-01T06:00:00.000Z';
const pressure: MeasurementInput = { type: 'blood pressure', measuredAt: AT, value: 120, diastolic: 80, unit: 'mmHg' };

describe('validateMeasurementInput', () => {
  it('accepts whole-number blood pressure', () => {
    expect(validateMeasurementInput(pressure)).toBeNull();
  });

  it('accepts blood pressure up to the PostgreSQL integer limit and rejects anything above it', () => {
    expect(validateMeasurementInput({ ...pressure, value: 2147483647, diastolic: 2147483647 })).toBeNull();
    expect(validateMeasurementInput({ ...pressure, value: 2147483648 })).toMatch(/whole number/);
    expect(validateMeasurementInput({ ...pressure, diastolic: 2147483648 })).toMatch(/whole number/);
  });

  it('rejects decimal blood pressure', () => {
    expect(validateMeasurementInput({ ...pressure, value: 120.5 })).toMatch(/whole number/);
    expect(validateMeasurementInput({ ...pressure, diastolic: 80.2 })).toMatch(/whole number/);
  });

  it.each([0, -1, -120])('rejects a blood pressure reading of %p', (bad) => {
    expect(validateMeasurementInput({ ...pressure, value: bad })).not.toBeNull();
    expect(validateMeasurementInput({ ...pressure, diastolic: bad })).not.toBeNull();
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('rejects a non-finite blood pressure of %p', (bad) => {
    expect(validateMeasurementInput({ ...pressure, value: bad })).not.toBeNull();
    expect(validateMeasurementInput({ ...pressure, diastolic: bad })).not.toBeNull();
  });

  it('rejects non-numeric and missing blood pressure', () => {
    expect(validateMeasurementInput({ ...pressure, value: '120' as unknown as number })).not.toBeNull();
    expect(validateMeasurementInput({ ...pressure, diastolic: null })).not.toBeNull();
  });

  it('accepts decimal blood glucose and weight in every unit', () => {
    expect(validateMeasurementInput({ type: 'blood glucose', measuredAt: AT, value: 6.1, diastolic: null, unit: 'mmol/L' })).toBeNull();
    expect(validateMeasurementInput({ type: 'blood glucose', measuredAt: AT, value: 95.5, diastolic: null, unit: 'mg/dL' })).toBeNull();
    expect(validateMeasurementInput({ type: 'weight', measuredAt: AT, value: 82.4, diastolic: null, unit: 'kg' })).toBeNull();
    expect(validateMeasurementInput({ type: 'weight', measuredAt: AT, value: 181.7, diastolic: null, unit: 'lb' })).toBeNull();
  });

  it.each([0, -3.2, Number.NaN, Number.POSITIVE_INFINITY])('rejects a weight or glucose of %p', (bad) => {
    expect(validateMeasurementInput({ type: 'weight', measuredAt: AT, value: bad, diastolic: null, unit: 'kg' })).not.toBeNull();
    expect(validateMeasurementInput({ type: 'blood glucose', measuredAt: AT, value: bad, diastolic: null, unit: 'mg/dL' })).not.toBeNull();
  });

  it('keeps the existing unit rules and the single number for glucose and weight', () => {
    expect(validateMeasurementInput({ ...pressure, unit: 'kg' })).not.toBeNull();
    expect(validateMeasurementInput({ type: 'weight', measuredAt: AT, value: 82, diastolic: null, unit: 'mmHg' })).not.toBeNull();
    expect(validateMeasurementInput({ type: 'weight', measuredAt: AT, value: 82, diastolic: 60, unit: 'kg' })).not.toBeNull();
  });

  it('rejects an invalid date and time', () => {
    expect(validateMeasurementInput({ ...pressure, measuredAt: 'not a date' })).not.toBeNull();
  });
});
