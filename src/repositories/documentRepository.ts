import { DATA_SOURCE, type DataSource } from '../config/dataSource';
import type { MedicalDocument, PickedFile } from '../models/MedicalDocument';
import { demoDocumentRepository } from './demo/demoDocumentRepository';
import { supabaseDocumentRepository } from './supabase/supabaseDocumentRepository';

/** The details a user can edit later (FR07). The file itself never changes. */
export type DocumentDetails = Pick<MedicalDocument, 'title' | 'category' | 'relevantDate'>;

/** The bytes of a stored document, with the type and the name to show. */
export type DocumentFile = {
  bytes: ArrayBuffer;
  mimeType: string;
  fileName: string;
};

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
  /**
   * Checks the file (type and real size, at most 10 MiB), stores it, then saves its details.
   * Throws `AppError('validation')` for a file that cannot be saved.
   */
  create(profileId: string, details: DocumentDetails, file: PickedFile): Promise<MedicalDocument>;
  /**
   * Details only: the file is never replaced. Takes the version that was loaded and throws
   * `AppError('stale_record')` if the document was changed since, or `AppError('not_found')`
   * if it no longer exists or is no longer accessible.
   */
  updateDetails(profileId: string, id: string, expectedVersion: number, details: DocumentDetails): Promise<MedicalDocument>;
  /**
   * Also unlinks the document from any prescription. Each affected prescription gets a new
   * version and updatedAt, like the backend's version trigger (contract §1.11), so an open
   * prescription form cannot restore the removed link. Its written details, medicines and
   * linked medication schedules stay (FR04, FR07).
   * Takes the version that was loaded; throws `AppError('stale_record')` if it is outdated,
   * and then changes nothing.
   * Supabase mode: only through the delete-document Edge Function, and only once it is enabled
   * (EXPO_PUBLIC_DOCUMENT_DELETION=enabled after deployment); until then it throws and changes
   * nothing. An interrupted deletion throws `AppError('unknown')`: the document stays hidden and
   * calling remove again with the same version finishes it.
   */
  remove(profileId: string, id: string, expectedVersion: number): Promise<void>;
  /**
   * The file's bytes, for viewing. In Supabase mode they come only through the
   * download-document Edge Function, which checks access on every request; never through a
   * direct storage download, a signed URL or a public URL.
   */
  downloadFile(profileId: string, documentId: string): Promise<DocumentFile>;
};

export function selectDocumentRepository(source: DataSource): DocumentRepository {
  return source === 'supabase' ? supabaseDocumentRepository : demoDocumentRepository;
}

export const documentRepository: DocumentRepository = selectDocumentRepository(DATA_SOURCE);
