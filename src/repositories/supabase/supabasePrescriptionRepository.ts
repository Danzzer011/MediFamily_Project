import { getSupabase, requireUserId } from '../../config/supabase';
import { AppError } from '../../models/errors';
import { DOCUMENT_CATEGORIES, type DocumentCategory, type MedicalDocument } from '../../models/MedicalDocument';
import type { Prescription, PrescriptionInput, PrescriptionMedicine } from '../../models/Prescription';
import { prescriptionInputProblem } from '../../models/prescriptionValidation';
import type { PrescriptionRepository } from '../prescriptionRepository';
import { unwrap } from './supabaseErrors';

// Rows of supabase/migrations/20261208120100_prescriptions.sql
export type PrescriptionMedicineRow = {
  id: string;
  medicine_name: string;
  dosage_instructions: string | null;
  medication_id: string | null;
  position: number;
};

export type PrescriptionRow = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
  profile_id: string;
  doctor_name: string;
  speciality: string;
  visit_date: string;
  attachment_document_id: string | null;
  prescription_medicines?: PrescriptionMedicineRow[] | null;
};

// A row of Mohab's medical_documents (metadata only; the file is opened through his
// download-document Edge Function, never from here).
type DocumentRow = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
  profile_id: string;
  title: string;
  category: string;
  relevant_date: string;
  storage_path: string;
  original_file_name: string;
  mime_type: string;
};

const PRESCRIPTION_COLUMNS =
  'id, version, created_at, updated_at, profile_id, doctor_name, speciality, visit_date, attachment_document_id, ' +
  'prescription_medicines(id, medicine_name, dosage_instructions, medication_id, position)';

const DOCUMENT_COLUMNS =
  'id, version, created_at, updated_at, profile_id, title, category, relevant_date, storage_path, original_file_name, mime_type';

// snake_case rows -> the app's Prescription model (medicines in their written order)
export function toPrescription(row: PrescriptionRow): Prescription {
  const medicines: PrescriptionMedicine[] = [...(row.prescription_medicines ?? [])]
    .sort((a, b) => a.position - b.position)
    .map((m) => ({
      id: m.id,
      medicineName: m.medicine_name,
      dosageInstructions: m.dosage_instructions,
      medicationId: m.medication_id,
      position: m.position,
    }));
  return {
    id: row.id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    profileId: row.profile_id,
    doctorName: row.doctor_name,
    speciality: row.speciality,
    visitDate: row.visit_date,
    medicines,
    attachmentDocumentId: row.attachment_document_id,
  };
}

function toDocument(row: DocumentRow): MedicalDocument {
  const category = (DOCUMENT_CATEGORIES as readonly string[]).includes(row.category)
    ? (row.category as DocumentCategory)
    : 'other';
  return {
    id: row.id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    profileId: row.profile_id,
    title: row.title,
    category,
    relevantDate: row.relevant_date,
    storagePath: row.storage_path,
    originalFileName: row.original_file_name,
    mimeType: row.mime_type,
  };
}

// The same rules as the form (models/prescriptionValidation.ts); the database checks them again.
function checkInput(input: PrescriptionInput): void {
  const problem = prescriptionInputProblem(input);
  if (problem) throw new AppError('validation', problem);
}

// The medicine list as save_prescription expects it. Ids are sent so rows keep their id; the
// server keeps an id only if it already belonged to this prescription.
function medicinesJson(input: PrescriptionInput) {
  return input.medicines.map((m) => ({
    id: m.id ?? null,
    medicine_name: m.medicineName.trim(),
    dosage_instructions: m.dosageInstructions?.trim() || null,
    medication_id: m.medicationId,
  }));
}

async function readPrescription(prescriptionId: string): Promise<PrescriptionRow | null> {
  return unwrap(
    await getSupabase().from('prescriptions').select(PRESCRIPTION_COLUMNS).eq('id', prescriptionId).maybeSingle<PrescriptionRow>(),
  );
}

// After an RPC: the function returns the prescription row; the medicine rows are read back with it.
async function savedPrescription(row: PrescriptionRow | null): Promise<Prescription> {
  if (!row || !row.id) throw new AppError('unknown');
  const full = await readPrescription(row.id);
  return toPrescription(full ?? row);
}

export const supabasePrescriptionRepository: PrescriptionRepository = {
  // Row-level security only returns prescriptions of profiles this account can open.
  async listPrescriptions(profileId) {
    const rows =
      unwrap(
        await getSupabase()
          .from('prescriptions')
          .select(PRESCRIPTION_COLUMNS)
          .eq('profile_id', profileId)
          .order('visit_date', { ascending: false })
          .order('created_at', { ascending: false })
          .returns<PrescriptionRow[]>(),
      ) ?? [];
    return rows.map(toPrescription);
  },

  async getPrescription(prescriptionId) {
    const row = await readPrescription(prescriptionId);
    if (!row) throw new AppError('not_found', 'This prescription no longer exists.');
    const prescription = toPrescription(row);
    if (!prescription.attachmentDocumentId) return { ...prescription, attachment: null, attachmentMissing: false };
    // Mohab's read policy hides documents that are being deleted: then the link shows as missing
    const document = unwrap(
      await getSupabase()
        .from('medical_documents')
        .select(DOCUMENT_COLUMNS)
        .eq('id', prescription.attachmentDocumentId)
        .eq('profile_id', prescription.profileId)
        .maybeSingle<DocumentRow>(),
    );
    return { ...prescription, attachment: document ? toDocument(document) : null, attachmentMissing: !document };
  },

  async createPrescription(profileId, input) {
    checkInput(input);
    await requireUserId();
    const row = unwrap(
      await getSupabase().rpc('save_prescription', {
        p_profile_id: profileId,
        p_prescription_id: null,
        p_expected_version: null,
        p_doctor_name: input.doctorName.trim(),
        p_speciality: input.speciality.trim(),
        p_visit_date: input.visitDate.trim(),
        p_attachment_document_id: input.attachmentDocumentId,
        p_medicines: medicinesJson(input),
      }),
    ) as PrescriptionRow | null;
    return savedPrescription(row);
  },

  async updatePrescription(profileId, prescriptionId, expectedVersion, input) {
    checkInput(input);
    await requireUserId();
    const row = unwrap(
      await getSupabase().rpc('save_prescription', {
        p_profile_id: profileId,
        p_prescription_id: prescriptionId,
        p_expected_version: expectedVersion,
        p_doctor_name: input.doctorName.trim(),
        p_speciality: input.speciality.trim(),
        p_visit_date: input.visitDate.trim(),
        p_attachment_document_id: input.attachmentDocumentId,
        p_medicines: medicinesJson(input),
      }),
    ) as PrescriptionRow | null;
    return savedPrescription(row);
  },

  // Removes the prescription and its medicine rows; linked medications and documents stay.
  async deletePrescription(profileId, prescriptionId, expectedVersion) {
    await requireUserId();
    unwrap(
      await getSupabase().rpc('delete_prescription', {
        p_profile_id: profileId,
        p_prescription_id: prescriptionId,
        p_expected_version: expectedVersion,
      }),
    );
  },

  async linkMedication(profileId, prescriptionId, expectedVersion, medicineId, medicationId) {
    await requireUserId();
    const row = unwrap(
      await getSupabase().rpc('link_prescription_medicine', {
        p_profile_id: profileId,
        p_prescription_id: prescriptionId,
        p_expected_version: expectedVersion,
        p_medicine_id: medicineId,
        p_medication_id: medicationId,
      }),
    ) as PrescriptionRow | null;
    return savedPrescription(row);
  },
};
