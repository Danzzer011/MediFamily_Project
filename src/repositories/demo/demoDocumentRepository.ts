// DEMONSTRATION DATA — see demoDatabase.ts.
import { AppError } from '../../models/errors';
import { normalisePickedFile, validatePickedFile, type MedicalDocument } from '../../models/MedicalDocument';
import type { DocumentRepository } from '../documentRepository';
import { demoRequest, demoTables, findAccessibleProfile, newDemoId, nowIso, removeWhere, requireDemoAccount } from './demoDatabase';
import { findForVersionedChange } from './demoVersioning';

const SEED_TIME = '2026-10-01T09:00:00.000Z';

// The same list the prescriptions use for their attachments, so both screens see every document.
const documents = demoTables.documents;

// Made-up documents for the demo profile. These file addresses are not real, so they show no preview.
function demo(n: number, title: string, category: MedicalDocument['category'], relevantDate: string, originalFileName: string, mimeType: string): MedicalDocument {
  return {
    id: `demo-document-${n}`,
    version: 1,
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
    profileId: 'demo-profile-father',
    title,
    category,
    relevantDate,
    storagePath: `demo-files/${originalFileName}`,
    originalFileName,
    mimeType,
  };
}

documents.push(
  demo(1, 'Prescription: Concor 5 mg, Glucophage 500 mg', 'prescription', '2026-10-12', 'IMG_2041.jpg', 'image/jpeg'),
  demo(2, 'Blood test results: HbA1c and lipids', 'lab_report', '2026-09-28', 'blood-test-sep-2026.pdf', 'application/pdf'),
  demo(3, 'Chest X-ray', 'scan', '2026-08-15', 'chest-xray.jpg', 'image/jpeg'),
  demo(4, 'Discharge report, Al Salam International Hospital, Maadi', 'other', '2026-03-03', 'discharge-report.pdf', 'application/pdf'),
  demo(5, 'Eye pressure results', 'lab_report', '2026-01-19', 'eye-pressure-jan.pdf', 'application/pdf'),
);

// Checks the caller may use the profile, like row-level security would.
function checkAccess(profileId: string) {
  findAccessibleProfile(profileId, requireDemoAccount().id);
}

// The document of this profile, if it is still at the version that was loaded.
function findCurrent(profileId: string, id: string, expectedVersion: number): MedicalDocument {
  return findForVersionedChange(documents, (d) => d.id === id && d.profileId === profileId, expectedVersion);
}

// Edits and deletions take the loaded version and change nothing if it is outdated.
export const demoDocumentRepository: DocumentRepository = {
  async list(profileId) {
    await demoRequest('read');
    checkAccess(profileId);
    return documents
      .filter((d) => d.profileId === profileId)
      .sort((a, b) => b.relevantDate.localeCompare(a.relevantDate))
      .map((d) => ({ ...d }));
  },

  async create(profileId, details, file) {
    await demoRequest('write');
    checkAccess(profileId);
    // the same supported types as prescription attachments and, later, the storage bucket (R7)
    const fileProblem = validatePickedFile(file);
    if (fileProblem) throw new AppError('validation', fileProblem);
    const checked = normalisePickedFile(file);
    const time = nowIso();
    const created: MedicalDocument = {
      ...details,
      id: newDemoId('document'),
      version: 1,
      createdAt: time,
      updatedAt: time,
      profileId,
      storagePath: checked.uri, // demo only: Phase 2 uploads the file to private storage
      originalFileName: checked.fileName,
      mimeType: checked.mimeType,
    };
    documents.push(created);
    return { ...created };
  },

  async updateDetails(profileId, id, expectedVersion, details) {
    await demoRequest('write');
    checkAccess(profileId);
    const existing = findCurrent(profileId, id, expectedVersion);
    Object.assign(existing, details, { version: existing.version + 1, updatedAt: nowIso() });
    return { ...existing };
  },

  async remove(profileId, id, expectedVersion) {
    await demoRequest('write');
    checkAccess(profileId);
    findCurrent(profileId, id, expectedVersion);
    removeWhere(documents, (d) => d.id === id);
    // a prescription keeps its written details, it only loses the link to this document
    for (const prescription of demoTables.prescriptions) {
      if (prescription.attachmentDocumentId === id) prescription.attachmentDocumentId = null;
    }
  },
};
