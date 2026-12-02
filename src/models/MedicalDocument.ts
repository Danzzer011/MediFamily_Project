import type { IsoDate, RecordMeta } from './common';

export const DOCUMENT_CATEGORIES = ['prescription', 'lab_report', 'scan', 'other'] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

/**
 * A medical document (FR07): an image or PDF with its descriptive details.
 * Prescription attachments (FR04) are stored once as documents like this and linked
 * to the prescription, so deleting the prescription keeps the document.
 */
export type MedicalDocument = RecordMeta & {
  profileId: string;
  title: string;
  category: DocumentCategory;
  relevantDate: IsoDate;
  /** Where the file is stored (a private storage path in Phase 2; a local file address in the demo). */
  storagePath: string;
  originalFileName: string;
  mimeType: string;
};

/** A file the user just took with the camera or chose, before it is uploaded. */
export type PickedFile = {
  uri: string;
  fileName: string;
  mimeType: string;
};

export function isPdf(file: { mimeType: string }): boolean {
  return file.mimeType === 'application/pdf';
}

/**
 * The only file types MediFamily stores (database contract R7). The same list is used for
 * medical documents and prescription attachments, and later for the storage bucket.
 */
export const SUPPORTED_FILE_TYPES = ['image/jpeg', 'image/png', 'image/heic', 'image/webp', 'application/pdf'] as const;
export type SupportedFileType = (typeof SUPPORTED_FILE_TYPES)[number];

export const UNSUPPORTED_FILE_MESSAGE = 'This file type is not supported. Choose a photo (JPEG, PNG, HEIC or WebP) or a PDF.';

// Non-standard names some devices report for a supported type. Only exact aliases belong here:
// "image/heif" is a different format and stays unsupported.
const MIME_TYPE_ALIASES: Readonly<Record<string, SupportedFileType>> = {
  'image/jpg': 'image/jpeg',
};

// "IMAGE/JPEG " -> "image/jpeg", "image/jpg" -> "image/jpeg". MIME types are not case-sensitive.
function normaliseMimeType(mimeType: string): string {
  const lower = mimeType.trim().toLowerCase();
  return MIME_TYPE_ALIASES[lower] ?? lower;
}

// True when the type, once normalised, is in SUPPORTED_FILE_TYPES ("image/jpg" counts as "image/jpeg").
export function isSupportedFileType(mimeType: unknown): boolean {
  return typeof mimeType === 'string' && (SUPPORTED_FILE_TYPES as readonly string[]).includes(normaliseMimeType(mimeType));
}

/**
 * Checks a file before it is saved (FR04, FR07). Returns a message, or null when the file can
 * be saved. Rejects a missing file, a missing address or name, and a missing or unsupported type.
 */
export function validatePickedFile(file: unknown): string | null {
  if (typeof file !== 'object' || file === null) return 'Take a photo or choose a file.';
  const { uri, fileName, mimeType } = file as Partial<Record<keyof PickedFile, unknown>>;
  if (typeof uri !== 'string' || !uri.trim()) return 'That file could not be opened. Try another one.';
  if (typeof fileName !== 'string' || !fileName.trim()) return 'That file could not be opened. Try another one.';
  if (!isSupportedFileType(mimeType)) return UNSUPPORTED_FILE_MESSAGE;
  return null;
}

/** The file with its type written the standard way, e.g. "image/jpeg". Call after validatePickedFile. */
export function normalisePickedFile(file: PickedFile): PickedFile {
  return { ...file, mimeType: normaliseMimeType(file.mimeType) };
}
