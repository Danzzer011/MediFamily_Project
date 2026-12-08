import { getSupabase, requireUserId } from '../../config/supabase';
import { AppError } from '../../models/errors';
import type { Medication, MedicationInput, MedicationStock } from '../../models/Medication';
import { medicationInputProblem } from '../../models/medicationValidation';
import { stockProblem } from '../../models/stock';
import type { MedicationRepository } from '../medicationRepository';
import { unwrap } from './supabaseErrors';

// One row of the medications table (supabase/migrations/20261208120000_medications_and_stock.sql).
export type MedicationRow = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
  profile_id: string;
  name: string;
  dosage_instructions: string;
  /** Postgres time[]: "08:00:00" strings. */
  reminder_times: string[];
  treatment_start: string;
  treatment_end: string | null;
  /** Postgres numeric: a number, or a string for some clients; null = not recorded. */
  remaining_quantity: number | string | null;
  stock_unit: string | null;
  refill_threshold: number | string | null;
};

export const MEDICATION_COLUMNS =
  'id, version, created_at, updated_at, profile_id, name, dosage_instructions, reminder_times, treatment_start, treatment_end, remaining_quantity, stock_unit, refill_threshold';

// "08:00:00" -> "08:00": the app keeps HH:mm.
function toDailyTime(value: string): string {
  return value.slice(0, 5);
}

// numeric -> number, keeping null as null (unknown stock is never turned into 0).
function toAmount(value: number | string | null): number | null {
  if (value === null || value === undefined) return null;
  const amount = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(amount) ? amount : null;
}

// snake_case database row -> the app's Medication model
export function toMedication(row: MedicationRow): Medication {
  return {
    id: row.id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    profileId: row.profile_id,
    name: row.name,
    dosageInstructions: row.dosage_instructions,
    reminderTimes: (row.reminder_times ?? []).map(toDailyTime).sort(),
    treatmentStart: row.treatment_start,
    treatmentEnd: row.treatment_end,
    remainingQuantity: toAmount(row.remaining_quantity),
    stockUnit: row.stock_unit,
    refillThreshold: toAmount(row.refill_threshold),
  };
}

// The same rules as the forms (models/medicationValidation.ts, models/stock.ts). The database
// checks them again, so a request that skips the app still cannot store invalid data.
function checkInput(input: MedicationInput): void {
  const problem = medicationInputProblem(input);
  if (problem) throw new AppError('validation', problem);
}

function checkStock(stock: MedicationStock | null): void {
  if (stock === null) return;
  const problem = stockProblem(stock);
  if (problem) throw new AppError('validation', problem);
}

// Changes go through the version-checked server functions; the app cannot UPDATE or DELETE
// medication rows directly. A stale version or a medication deleted meanwhile -> 'stale_record';
// no access to the profile -> 'not_found' (mapped by unwrap / toSupabaseAppError).
async function callMedicationFunction(name: string, args: Record<string, unknown>): Promise<Medication> {
  const row = unwrap(await getSupabase().rpc(name, args)) as MedicationRow | null;
  if (!row || !row.id) throw new AppError('unknown');
  return toMedication(row);
}

export const supabaseMedicationRepository: MedicationRepository = {
  // Row-level security only returns medications of profiles this account can open.
  async listMedications(profileId) {
    const rows =
      unwrap(
        await getSupabase()
          .from('medications')
          .select(MEDICATION_COLUMNS)
          .eq('profile_id', profileId)
          .returns<MedicationRow[]>(),
      ) ?? [];
    return rows.map(toMedication).sort((a, b) => a.name.localeCompare(b.name));
  },

  async getMedication(medicationId) {
    const row = unwrap(
      await getSupabase().from('medications').select(MEDICATION_COLUMNS).eq('id', medicationId).maybeSingle<MedicationRow>(),
    );
    // deleted, or hidden by row-level security
    if (!row) throw new AppError('not_found', 'This medication no longer exists.');
    return toMedication(row);
  },

  // A new schedule is a plain insert, allowed by the "create with access" policy. The database
  // sets the version and timestamps and starts the stock as not recorded.
  async createMedication(profileId, input) {
    checkInput(input);
    await requireUserId();
    const row = unwrap(
      await getSupabase()
        .from('medications')
        .insert({
          profile_id: profileId,
          name: input.name.trim(),
          dosage_instructions: input.dosageInstructions.trim(),
          reminder_times: input.reminderTimes,
          treatment_start: input.treatmentStart,
          treatment_end: input.treatmentEnd,
        })
        .select(MEDICATION_COLUMNS)
        .single<MedicationRow>(),
    );
    if (!row) throw new AppError('unknown');
    return toMedication(row);
  },

  async updateMedication(profileId, medicationId, expectedVersion, input) {
    checkInput(input);
    await requireUserId();
    return callMedicationFunction('update_medication', {
      p_profile_id: profileId,
      p_medication_id: medicationId,
      p_expected_version: expectedVersion,
      p_name: input.name.trim(),
      p_dosage_instructions: input.dosageInstructions.trim(),
      p_reminder_times: input.reminderTimes,
      p_treatment_start: input.treatmentStart,
      p_treatment_end: input.treatmentEnd,
    });
  },

  async deleteMedication(profileId, medicationId, expectedVersion) {
    await requireUserId();
    unwrap(
      await getSupabase().rpc('delete_medication', {
        p_profile_id: profileId,
        p_medication_id: medicationId,
        p_expected_version: expectedVersion,
      }),
    );
  },

  // FR06: stock entered by hand, or null = not recorded. Reminders never call this.
  async updateStock(profileId, medicationId, expectedVersion, stock) {
    checkStock(stock);
    await requireUserId();
    return callMedicationFunction('update_medication_stock', {
      p_profile_id: profileId,
      p_medication_id: medicationId,
      p_expected_version: expectedVersion,
      p_remaining_quantity: stock?.remainingQuantity ?? null,
      p_stock_unit: stock ? stock.stockUnit.trim() : null,
      p_refill_threshold: stock?.refillThreshold ?? null,
    });
  },
};
