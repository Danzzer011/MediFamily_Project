import type { Prescription, PrescriptionInput, PrescriptionWithAttachment } from '../models/Prescription';
import { demoPrescriptionRepository } from './demo/demoPrescriptionRepository';

/**
 * Prescriptions (FR04) of one profile. Every operation acts as the signed-in account
 * and requires access to the profile. Updates and deletions take the version that was
 * loaded and throw `AppError('stale_record')` if the prescription has changed since.
 *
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
  updatePrescription(prescriptionId: string, expectedVersion: number, input: PrescriptionInput): Promise<Prescription>;
  /** Removes the prescription and its medicine list. Linked medications and documents stay. */
  deletePrescription(prescriptionId: string, expectedVersion: number): Promise<void>;
  /** Links one prescribed medicine to a medication schedule of the same profile. */
  linkMedication(
    prescriptionId: string,
    expectedVersion: number,
    medicineId: string,
    medicationId: string,
  ): Promise<Prescription>;
};

// Phase 1 demonstration data, still in use until the shared Supabase foundation (Daniel) exists.
// The Supabase adapter will implement this same interface; screens and ViewModels will not change.
export const prescriptionRepository: PrescriptionRepository = demoPrescriptionRepository;
