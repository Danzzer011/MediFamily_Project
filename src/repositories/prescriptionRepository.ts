import type { Prescription, PrescriptionInput, PrescriptionWithAttachment } from '../models/Prescription';
import { DATA_SOURCE } from '../config/dataSource';
import { demoPrescriptionRepository } from './demo/demoPrescriptionRepository';
import { pendingPrescriptionRepository } from './supabase/pendingPrescriptionRepository';

/**
 * Prescriptions (FR04) of one profile. Every operation acts as the signed-in account
 * and requires access to the profile. Updates and deletions take the version that was
 * loaded and throw `AppError('stale_record')` if the prescription has changed since.
 *
 * - Changes take the profile id: the server locks the profile first and never reveals records of
 *   profiles the account cannot open (no access -> not_found; changed or deleted -> stale_record).
 * - The prescription and its medicine list are always saved together (all or nothing).
 * - Linked medications and the attached document must belong to the same profile.
 * - Attachments are uploaded with the document repository (FR07) and only linked here,
 *   so each file is stored once.
 */
export type PrescriptionRepository = {
  /** The profile's prescriptions, newest visit first. */
  listPrescriptions(profileId: string): Promise<Prescription[]>;
  getPrescription(prescriptionId: string): Promise<PrescriptionWithAttachment>;
  createPrescription(profileId: string, input: PrescriptionInput): Promise<Prescription>;
  updatePrescription(profileId: string, prescriptionId: string, expectedVersion: number, input: PrescriptionInput): Promise<Prescription>;
  /** Removes the prescription and its medicine list. Linked medications and documents stay. */
  deletePrescription(profileId: string, prescriptionId: string, expectedVersion: number): Promise<void>;
  /** Links one prescribed medicine to a medication schedule of the same profile. */
  linkMedication(
    profileId: string,
    prescriptionId: string,
    expectedVersion: number,
    medicineId: string,
    medicationId: string,
  ): Promise<Prescription>;
};

// Demo data by default. In Supabase mode the adapter (supabasePrescriptionRepository) is ready and
// tested, but it is switched on only together with Mohab's Supabase documentRepository: until that
// is merged, documentRepository is still the demo one, and a new attachment would be uploaded into
// demo data with a real login. Switch: replace pendingPrescriptionRepository below with
// supabasePrescriptionRepository once documentRepository uses Supabase.
export const prescriptionRepository: PrescriptionRepository =
  DATA_SOURCE === 'supabase' ? pendingPrescriptionRepository : demoPrescriptionRepository;
