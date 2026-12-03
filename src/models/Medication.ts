import type { IsoDate, RecordMeta } from './common';
import { todayIsoDate } from './dates';
import { refillStatus } from './stock';

/** A daily clock time, formatted HH:mm (24-hour), in the profile's time zone. */
export type DailyTime = string;

/**
 * A medication schedule (FR03) for one profile.
 * The stock fields (FR06) live on the same row: either all three are set,
 * or all three are null ("not tracked") — null never means zero stock.
 */
export type Medication = RecordMeta & {
  profileId: string;
  name: string;
  dosageInstructions: string;
  /** At least one, no duplicates, sorted earliest first. */
  reminderTimes: DailyTime[];
  treatmentStart: IsoDate;
  /** null means no scheduled end: reminders continue until the medication is removed. */
  treatmentEnd: IsoDate | null;
  remainingQuantity: number | null;
  stockUnit: string | null;
  refillThreshold: number | null;
};

/** Schedule fields that authorised users create and edit (FR03). */
export type MedicationInput = {
  name: string;
  dosageInstructions: string;
  reminderTimes: DailyTime[];
  treatmentStart: IsoDate;
  treatmentEnd: IsoDate | null;
};

export type TreatmentStatus = 'not_started' | 'active' | 'ended';

// Where today falls in the treatment period. Reminders only happen while it is 'active' (FR03).
export function treatmentStatus(medication: Pick<Medication, 'treatmentStart' | 'treatmentEnd'>, today: IsoDate = todayIsoDate()): TreatmentStatus {
  if (today < medication.treatmentStart) return 'not_started';
  if (medication.treatmentEnd !== null && today > medication.treatmentEnd) return 'ended';
  return 'active';
}

// Reminder instants are planned in reminderPlan.ts, in the profile's time zone.

/** Stock details (FR06), entered and updated by hand. `null` means stock is not tracked. */
export type MedicationStock = {
  remainingQuantity: number;
  stockUnit: string;
  refillThreshold: number;
};

export const COMMON_STOCK_UNITS = ['tablets', 'capsules', 'mL', 'doses'] as const;

// The saved stock, or null when this medication's stock is not tracked.
export function stockOf(medication: Medication): MedicationStock | null {
  if (medication.remainingQuantity === null || medication.stockUnit === null || medication.refillThreshold === null) {
    return null;
  }
  return {
    remainingQuantity: medication.remainingQuantity,
    stockUnit: medication.stockUnit,
    refillThreshold: medication.refillThreshold,
  };
}

// FR06: the in-app refill alert shows while the quantity is at or below the threshold,
// and clears as soon as it rises above it. Untracked stock never shows an alert.
// The rule itself lives in stock.ts (refillStatus) so it is tested in one place.
export function needsRefill(medication: Pick<Medication, 'remainingQuantity' | 'stockUnit' | 'refillThreshold'>): boolean {
  return refillStatus(medication) === 'refill_needed';
}
