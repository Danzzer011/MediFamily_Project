import { normaliseDailyTime } from './dates';
import type { MedicationInput } from './Medication';
import {
  validateDosageInstructions,
  validateMedicationName,
  validateReminderTime,
  validateTreatmentEnd,
  validateTreatmentStart,
} from './validation';

/**
 * FR03 medication rules in one place. The form ViewModel uses them to show field errors,
 * and the repository runs the same check before storing, so a bypassed form cannot save
 * an invalid schedule. (In Phase 2 the database repeats the key checks as constraints.)
 */

/** A hard upper limit so the reminder planner never has to deal with an absurd schedule. */
export const MAX_REMINDER_TIMES = 12;

export type MedicationFormValues = {
  name: string;
  dosage: string;
  /** The reminder time fields in the order shown, e.g. ["08:00", "8:0", ""]. */
  times: string[];
  startDate: string;
  endDate: string;
};

export type MedicationFormErrors = {
  name: string;
  dosage: string;
  /** One message per time field, same order as `times` ('' when that field is fine). */
  times: string[];
  /** A message about the list as a whole, e.g. no times at all. */
  timesList: string;
  startDate: string;
  endDate: string;
};

export type MedicationFormResult =
  | { ok: true; input: MedicationInput; normalisedTimes: string[] }
  | { ok: false; errors: MedicationFormErrors; normalisedTimes: string[] };

/**
 * Checks the Add/Edit medication form. Text is trimmed before checking, times such as
 * "8:5" are normalised to "08:05", "8:00" and "08:00" count as the same (duplicate) time,
 * and a blank end date means an open-ended treatment (null), which is valid.
 */
export function validateMedicationForm(values: MedicationFormValues): MedicationFormResult {
  const normalisedTimes = values.times.map((time) => normaliseDailyTime(time));

  const seen = new Set<string>();
  const timeErrors = normalisedTimes.map((time) => {
    const problem = validateReminderTime(time);
    if (problem) return problem;
    if (seen.has(time)) return 'This time is already in the list.';
    seen.add(time);
    return '';
  });

  let timesList = '';
  if (normalisedTimes.length === 0) timesList = 'Add at least one daily reminder time.';
  else if (normalisedTimes.length > MAX_REMINDER_TIMES) timesList = `Use at most ${MAX_REMINDER_TIMES} reminder times a day.`;

  const errors: MedicationFormErrors = {
    name: validateMedicationName(values.name) ?? '',
    dosage: validateDosageInstructions(values.dosage) ?? '',
    times: timeErrors,
    timesList,
    startDate: validateTreatmentStart(values.startDate) ?? '',
    endDate: validateTreatmentEnd(values.startDate, values.endDate) ?? '',
  };

  const hasError =
    errors.name || errors.dosage || errors.timesList || errors.startDate || errors.endDate || timeErrors.some(Boolean);
  if (hasError) return { ok: false, errors, normalisedTimes };

  const endDate = values.endDate.trim();
  return {
    ok: true,
    normalisedTimes,
    input: {
      name: values.name.trim(),
      dosageInstructions: values.dosage.trim(),
      reminderTimes: [...normalisedTimes].sort(),
      treatmentStart: values.startDate.trim(),
      treatmentEnd: endDate ? endDate : null,
    },
  };
}

/**
 * Re-checks an already-built input (repository / backend side). Returns the first problem,
 * or null when the input is valid.
 */
export function medicationInputProblem(input: MedicationInput): string | null {
  const result = validateMedicationForm({
    name: input.name,
    dosage: input.dosageInstructions,
    times: input.reminderTimes,
    startDate: input.treatmentStart,
    endDate: input.treatmentEnd ?? '',
  });
  if (result.ok) {
    // the stored list must already be in normal form (no "8:00" next to "08:00")
    if (input.reminderTimes.some((time, i) => time !== result.normalisedTimes[i])) {
      return 'Every reminder time must be written as HH:mm.';
    }
    return null;
  }
  const { errors } = result;
  return (
    errors.name ||
    errors.dosage ||
    errors.timesList ||
    errors.times.find(Boolean) ||
    errors.startDate ||
    errors.endDate ||
    'Please check the medication details.'
  );
}
