// DEMONSTRATION DATA — see demoDatabase.ts.
import { AppError } from '../../models/errors';
import type { Prescription, PrescriptionInput } from '../../models/Prescription';
import { prescriptionInputProblem } from '../../models/prescriptionValidation';
import type { PrescriptionRepository } from '../prescriptionRepository';
import {
  demoRequest,
  demoTables,
  findAccessibleProfile,
  newDemoId,
  nowIso,
  removeWhere,
  requireDemoAccount,
} from './demoDatabase';

/**
 * The backend checks the same rules as the form (in Phase 2: database constraints and the
 * atomic save function). Everything is checked BEFORE anything is changed, so a rejected
 * save never leaves a half-saved prescription.
 */
function checkInput(profileId: string, input: PrescriptionInput): void {
  const problem = prescriptionInputProblem(input);
  if (problem) throw new AppError('validation', problem);
  // a link must point to a medication of the same profile
  for (const medicine of input.medicines) {
    if (
      medicine.medicationId !== null &&
      !demoTables.medications.some((m) => m.id === medicine.medicationId && m.profileId === profileId)
    ) {
      throw new AppError('stale_record', 'A linked medication schedule no longer exists. Load the latest version and choose again.');
    }
  }
  // the attachment must be an existing document of the same profile (never another profile's file)
  if (
    input.attachmentDocumentId !== null &&
    !demoTables.documents.some((d) => d.id === input.attachmentDocumentId && d.profileId === profileId)
  ) {
    throw new AppError('not_found', 'The attached document no longer exists. Choose the attachment again.');
  }
}

function copyPrescription(prescription: Prescription): Prescription {
  return { ...prescription, medicines: prescription.medicines.map((m) => ({ ...m })) };
}

// Rows keep their id only if it already belongs to this prescription; anything else is a new row.
function medicinesFrom(input: PrescriptionInput, existing: Prescription['medicines'] = []): Prescription['medicines'] {
  const existingIds = new Set(existing.map((m) => m.id));
  return input.medicines.map((medicine, position) => ({
    id: medicine.id && existingIds.has(medicine.id) ? medicine.id : newDemoId('prescription-medicine'),
    medicineName: medicine.medicineName.trim(),
    dosageInstructions: medicine.dosageInstructions?.trim() || null,
    medicationId: medicine.medicationId,
    position,
  }));
}

/**
 * Finds a prescription for a versioned change, in the same order as the server functions: the
 * profile is checked first, then the prescription of THAT profile (missing or changed -> stale).
 */
function findCurrentPrescription(profileId: string, prescriptionId: string, expectedVersion: number): Prescription {
  const account = requireDemoAccount();
  findAccessibleProfile(profileId, account.id);
  const prescription = demoTables.prescriptions.find((p) => p.id === prescriptionId && p.profileId === profileId);
  if (!prescription) throw new AppError('stale_record', 'This prescription was deleted by someone else.');
  if (prescription.version !== expectedVersion) throw new AppError('stale_record');
  return prescription;
}

export const demoPrescriptionRepository: PrescriptionRepository = {
  async listPrescriptions(profileId) {
    await demoRequest('read');
    const account = requireDemoAccount();
    findAccessibleProfile(profileId, account.id);
    return demoTables.prescriptions
      .filter((p) => p.profileId === profileId)
      .sort((a, b) => b.visitDate.localeCompare(a.visitDate) || b.createdAt.localeCompare(a.createdAt))
      .map(copyPrescription);
  },

  async getPrescription(prescriptionId) {
    await demoRequest('read');
    const account = requireDemoAccount();
    const prescription = demoTables.prescriptions.find((p) => p.id === prescriptionId);
    if (!prescription) throw new AppError('not_found', 'This prescription no longer exists.');
    findAccessibleProfile(prescription.profileId, account.id);
    const attachment =
      demoTables.documents.find((d) => d.id === prescription.attachmentDocumentId && d.profileId === prescription.profileId) ??
      null;
    return {
      ...copyPrescription(prescription),
      attachment: attachment ? { ...attachment } : null,
      attachmentMissing: prescription.attachmentDocumentId !== null && attachment === null,
    };
  },

  async createPrescription(profileId, input) {
    await demoRequest('write');
    const account = requireDemoAccount();
    findAccessibleProfile(profileId, account.id);
    checkInput(profileId, input);
    const time = nowIso();
    const prescription: Prescription = {
      id: newDemoId('prescription'),
      version: 1,
      createdAt: time,
      updatedAt: time,
      profileId,
      doctorName: input.doctorName.trim(),
      speciality: input.speciality.trim(),
      visitDate: input.visitDate.trim(),
      medicines: medicinesFrom(input),
      attachmentDocumentId: input.attachmentDocumentId,
    };
    demoTables.prescriptions.push(prescription);
    return copyPrescription(prescription);
  },

  async updatePrescription(profileId, prescriptionId, expectedVersion, input) {
    await demoRequest('write');
    const prescription = findCurrentPrescription(profileId, prescriptionId, expectedVersion);
    checkInput(prescription.profileId, input);
    // one synchronous step: the prescription and all its medicine rows change together
    Object.assign(prescription, {
      doctorName: input.doctorName.trim(),
      speciality: input.speciality.trim(),
      visitDate: input.visitDate.trim(),
      medicines: medicinesFrom(input, prescription.medicines),
      attachmentDocumentId: input.attachmentDocumentId,
      version: prescription.version + 1,
      updatedAt: nowIso(),
    });
    return copyPrescription(prescription);
  },

  async deletePrescription(profileId, prescriptionId, expectedVersion) {
    await demoRequest('write');
    findCurrentPrescription(profileId, prescriptionId, expectedVersion);
    // the medicine rows go with the prescription; linked medication schedules and the
    // attached medical document are separate records and are kept (FR04, data plan §8)
    removeWhere(demoTables.prescriptions, (p) => p.id === prescriptionId);
  },

  async linkMedication(profileId, prescriptionId, expectedVersion, medicineId, medicationId) {
    await demoRequest('write');
    const prescription = findCurrentPrescription(profileId, prescriptionId, expectedVersion);
    const medicine = prescription.medicines.find((m) => m.id === medicineId);
    if (!medicine) throw new AppError('stale_record');
    if (!demoTables.medications.some((m) => m.id === medicationId && m.profileId === prescription.profileId)) {
      throw new AppError('not_found', 'This medication no longer exists.');
    }
    medicine.medicationId = medicationId;
    prescription.version += 1;
    prescription.updatedAt = nowIso();
    return copyPrescription(prescription);
  },
};
