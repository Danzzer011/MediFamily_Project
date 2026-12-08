import { toTimestamp, validateDateTime } from './dateTime';
import {
  MAX_DURATION_MINUTES,
  MAX_SEVERITY,
  MAX_SYMPTOM_NAME_LENGTH,
  MAX_SYMPTOM_NOTES_LENGTH,
  MIN_SEVERITY,
  type BodyArea,
  type SymptomInput,
} from './Symptom';

/** The form's raw text, before it is checked. */
export type SymptomFormValues = {
  name: string;
  severity: number | null;
  date: string;
  time: string;
  duration: string; // minutes
  notes: string;
  bodyArea: BodyArea | null; // optional
};

export type SymptomFormErrors = Partial<Record<keyof SymptomFormValues, string>>;

export function validateSeverity(severity: number | null): string | null {
  if (severity === null) return 'Choose a severity from 1 to 10.';
  if (!Number.isInteger(severity) || severity < MIN_SEVERITY || severity > MAX_SEVERITY) {
    return 'Severity must be a whole number from 1 to 10.';
  }
  return null;
}

// Digits only, so "-5", "1.5" and "abc" are all rejected.
export function validateDuration(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return 'Enter how long it lasted, in minutes.';
  if (!/^\d+$/.test(trimmed)) return 'Use whole minutes of 0 or more, e.g. 45.';
  if (Number(trimmed) > MAX_DURATION_MINUTES) return 'Enter at most 31 days (44640 minutes).';
  return null;
}

/**
 * Checks the whole form. Returns the input to save, or the message for each wrong field.
 * The date and time are read in the profile's time zone and cannot be in the future.
 */
export function validateSymptomForm(
  values: SymptomFormValues,
  timeZone: string,
  now: Date = new Date(),
): { input: SymptomInput; errors: null } | { input: null; errors: SymptomFormErrors } {
  const errors: SymptomFormErrors = {};

  const name = values.name.trim();
  if (!name) errors.name = 'Enter the symptom name.';
  else if (name.length > MAX_SYMPTOM_NAME_LENGTH) errors.name = `Use at most ${MAX_SYMPTOM_NAME_LENGTH} characters.`;

  const severity = validateSeverity(values.severity);
  if (severity) errors.severity = severity;

  const dateTime = validateDateTime(values.date, values.time);
  if (dateTime.date) errors.date = dateTime.date;
  if (dateTime.time) errors.time = dateTime.time;

  const duration = validateDuration(values.duration);
  if (duration) errors.duration = duration;

  const notes = values.notes.trim();
  if (notes.length > MAX_SYMPTOM_NOTES_LENGTH) errors.notes = `Use at most ${MAX_SYMPTOM_NOTES_LENGTH} characters.`;

  let startedAt = '';
  if (!dateTime.date && !dateTime.time) {
    startedAt = toTimestamp(values.date, values.time, timeZone);
    if (new Date(startedAt).getTime() > now.getTime()) errors.date = 'The date and time cannot be in the future.';
  }

  if (Object.keys(errors).length > 0) return { input: null, errors };
  return {
    input: {
      name,
      severity: values.severity as number,
      startedAt,
      durationMinutes: Number(values.duration.trim()),
      notes: notes || null,
      bodyArea: values.bodyArea,
    },
    errors: null,
  };
}
