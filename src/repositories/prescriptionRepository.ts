import type { Prescription, PrescriptionInput, PrescriptionWithAttachment } from '../models/Prescription';
import { DATA_SOURCE } from '../config/dataSource';
import { demoPrescriptionRepository } from './demo/demoPrescriptionRepository';
import { supabasePrescriptionRepository } from './supabase/supabasePrescriptionRepository';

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

// Demo data by default. In Supabase mode prescriptions are saved in Supabase, and attachments are
// medical documents of the same profile (Mohab's Supabase documentRepository).
export const prescriptionRepository: PrescriptionRepository =
  DATA_SOURCE === 'supabase' ? supabasePrescriptionRepository : demoPrescriptionRepository;
