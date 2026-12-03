import type { IsoDate, RecordMeta } from './common';
import type { MedicalDocument } from './MedicalDocument';

/**
 * One medicine as written on a prescription (FR04). The name and instructions are a
 * snapshot: editing or removing a linked medication schedule never rewrites them.
 */
export type PrescriptionMedicine = {
  id: string;
  medicineName: string;
  dosageInstructions: string | null;
  /** Optional link to a medication schedule of the same profile. */
  medicationId: string | null;
  position: number;
};

/** A prescription record (FR04). It always lists at least one medicine. */
export type Prescription = RecordMeta & {
  profileId: string;
  doctorName: string;
  speciality: string;
  visitDate: IsoDate;
  medicines: PrescriptionMedicine[];
  /** Optional link to one medical document (image or PDF) of the same profile. */
  attachmentDocumentId: string | null;
};

/** A prescription together with its attached document, as shown on its page. */
export type PrescriptionWithAttachment = Prescription & {
  attachment: MedicalDocument | null;
  /** True when a link is saved but the document cannot be read (deleted or no access). */
  attachmentMissing: boolean;
};

/** One medicine row in the form. Rows that already exist keep their `id`. */
export type PrescriptionMedicineInput = {
  id?: string;
  medicineName: string;
  dosageInstructions: string | null;
  medicationId: string | null;
};

/**
 * Prescription fields that authorised users create and edit (FR04).
 * The attachment is a link to a medical document of the same profile. The file itself is
 * uploaded once through the shared document repository (Mohab, FR07), never by prescriptions.
 * Setting it to null only unlinks it: the document stays in the profile's medical documents.
 */
export type PrescriptionInput = {
  doctorName: string;
  speciality: string;
  visitDate: IsoDate;
  medicines: PrescriptionMedicineInput[];
  attachmentDocumentId: string | null;
};
