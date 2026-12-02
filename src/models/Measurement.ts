import type { IsoTimestamp, RecordMeta } from './common';
import { isPositiveFiniteNumber, isPositiveWholeNumber } from './numbers';

export const MEASUREMENT_TYPES = ['blood pressure', 'blood glucose', 'weight'] as const;
export type MeasurementType = (typeof MEASUREMENT_TYPES)[number];

export type MeasurementUnit = 'mmHg' | 'mg/dL' | 'mmol/L' | 'kg' | 'lb';

/** The units the user can pick for each type. The first one is the default. */
export const UNITS_BY_TYPE: Record<MeasurementType, readonly MeasurementUnit[]> = {
  'blood pressure': ['mmHg'],
  'blood glucose': ['mg/dL', 'mmol/L'],
  weight: ['kg', 'lb'],
};

/** What the user types in the measurement form (FR08). */
export type MeasurementInput = {
  type: MeasurementType;
  measuredAt: IsoTimestamp;
  /** The reading. For blood pressure this is the systolic (top) number. */
  value: number;
  /** Only for blood pressure: the diastolic (bottom) number. Otherwise null. */
  diastolic: number | null;
  /** Saved with every reading and always shown next to it. */
  unit: MeasurementUnit;
};

export type Measurement = RecordMeta & MeasurementInput & { profileId: string };

/**
 * The saving rules for a reading (FR08), checked again by the repository even after the form:
 * - blood pressure: both numbers are whole numbers above zero (database contract R6),
 * - blood glucose and weight: a number above zero (decimals allowed) and no bottom number,
 * - the unit belongs to the type, and the date and time is a real moment.
 * Returns a message, or null when the reading can be saved. There are no medical limits here.
 */
export function validateMeasurementInput(input: MeasurementInput): string | null {
  if (!MEASUREMENT_TYPES.includes(input.type)) return 'Choose blood pressure, blood glucose or weight.';
  if (!UNITS_BY_TYPE[input.type].includes(input.unit)) return 'Choose a unit for this type of reading.';
  if (typeof input.measuredAt !== 'string' || Number.isNaN(Date.parse(input.measuredAt))) return 'Enter the date and time.';
  if (input.type === 'blood pressure') {
    if (!isPositiveWholeNumber(input.value)) return 'Enter the top number as a whole number above zero, like 130.';
    if (!isPositiveWholeNumber(input.diastolic)) return 'Enter the bottom number as a whole number above zero, like 85.';
    return null;
  }
  if (!isPositiveFiniteNumber(input.value)) return 'Enter a number above zero.';
  if (input.diastolic !== null) return 'Only blood pressure has a bottom number.';
  return null;
}

// "120/80 mmHg" or "95 mg/dL". Only shows the saved numbers: no diagnosis, no warnings.
export function formatReading(m: Pick<MeasurementInput, 'type' | 'value' | 'diastolic' | 'unit'>): string {
  return m.type === 'blood pressure' ? `${m.value}/${m.diastolic} ${m.unit}` : `${m.value} ${m.unit}`;
}
