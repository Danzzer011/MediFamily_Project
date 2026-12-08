import { DATA_SOURCE } from '../config/dataSource';
import type { Medication, MedicationInput, MedicationStock } from '../models/Medication';
import { demoMedicationRepository } from './demo/demoMedicationRepository';
import { supabaseMedicationRepository } from './supabase/supabaseMedicationRepository';

/**
 * Medication schedules (FR03) and their stock (FR06) of one profile. Every operation acts as
 * the signed-in account and requires access to the profile.
 *
 * Changes take the profile id and the version that was loaded. They throw
 * `AppError('stale_record')` if the medication changed or was deleted since, and
 * `AppError('not_found')` if the account cannot access the profile (any more). Passing the
 * profile id lets the server lock the profile first and never reveal records of other profiles.
 */
export type MedicationRepository = {
  /** The profile's medications, sorted by name. */
  listMedications(profileId: string): Promise<Medication[]>;
  getMedication(medicationId: string): Promise<Medication>;
  createMedication(profileId: string, input: MedicationInput): Promise<Medication>;
  updateMedication(profileId: string, medicationId: string, expectedVersion: number, input: MedicationInput): Promise<Medication>;
  /** Removes the schedule and its stock fields. Prescriptions keep their written medicine list (FR04). */
  deleteMedication(profileId: string, medicationId: string, expectedVersion: number): Promise<void>;
  /**
   * FR06: saves the stock entered by hand, or stops tracking it (null = not recorded).
   * Reminders never call this: stock only changes when a person updates it.
   */
  updateStock(profileId: string, medicationId: string, expectedVersion: number, stock: MedicationStock | null): Promise<Medication>;
};

// Demo data by default; Supabase when EXPO_PUBLIC_DATA_SOURCE=supabase (src/config/dataSource.ts).
// Never mixed: in Supabase mode the demo records and demo login are not used.
export const medicationRepository: MedicationRepository =
  DATA_SOURCE === 'supabase' ? supabaseMedicationRepository : demoMedicationRepository;
