import type { MedicalDocument, PickedFile } from '../models/MedicalDocument';
import { demoDocumentRepository } from './demo/demoDocumentRepository';

/** The details a user can edit later (FR07). The file itself never changes. */
export type DocumentDetails = Pick<MedicalDocument, 'title' | 'category' | 'relevantDate'>;

/** Medical documents of one profile (FR07). The caller must have access to the profile. */
export type DocumentRepository = {
  /** Newest relevant date first. Includes the attachments of prescriptions. */
  list(profileId: string): Promise<MedicalDocument[]>;
  /**
   * One document of this profile, for example when a link opens it. Returns null when the
   * document does not exist, belongs to another profile, or the caller cannot access the
   * profile, so nothing about other profiles is revealed.
   */
  get(profileId: string, documentId: string): Promise<MedicalDocument | null>;
  create(profileId: string, details: DocumentDetails, file: PickedFile): Promise<MedicalDocument>;
  /**
   * Details only: the file is never replaced. Takes the version that was loaded and throws
   * `AppError('stale_record')` if the document was changed or deleted since.
   */
  updateDetails(profileId: string, id: string, expectedVersion: number, details: DocumentDetails): Promise<MedicalDocument>;
  /**
   * Also unlinks the document from any prescription. Each affected prescription gets a new
   * version and updatedAt, like the backend's version trigger (contract §1.11), so an open
   * prescription form cannot restore the removed link. Its written details, medicines and
   * linked medication schedules stay (FR04, FR07).
   * Takes the version that was loaded; throws `AppError('stale_record')` if it is outdated,
   * and then changes nothing.
   */
  remove(profileId: string, id: string, expectedVersion: number): Promise<void>;
};

// Phase 1: demonstration data. Replace with the Supabase adapter in Phase 2.
export const documentRepository: DocumentRepository = demoDocumentRepository;
