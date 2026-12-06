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
export function normaliseMimeType(mimeType: string): string {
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

/** The largest file MediFamily stores: 10 MiB, the same limit as the storage bucket. */
export const MAX_DOCUMENT_BYTES = 10485760;

export const EMPTY_FILE_MESSAGE = 'This file is empty. Choose another one.';
export const FILE_TOO_LARGE_MESSAGE = 'This file is larger than 10 MB. Choose a smaller one.';

/** Checks the real size of the file's bytes. Returns a message, or null when the size is allowed. */
export function validateFileSize(byteLength: number): string | null {
  if (!Number.isInteger(byteLength) || byteLength <= 0) return EMPTY_FILE_MESSAGE;
  if (byteLength > MAX_DOCUMENT_BYTES) return FILE_TOO_LARGE_MESSAGE;
  return null;
}

const STORAGE_EXTENSION_BY_TYPE: Readonly<Record<SupportedFileType, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

const MAX_STORAGE_NAME_LENGTH = 100;

/**
 * A safe last part for the storage path: letters, digits, ".", "_" and "-" only, with the extension
 * of the (normalised) type. The original name is kept separately in originalFileName.
 */
export function storageFileName(originalName: string, mimeType: string): string {
  const extension = STORAGE_EXTENSION_BY_TYPE[normaliseMimeType(mimeType) as SupportedFileType] ?? 'bin';
  const lastPart = originalName.split(/[\\/]/).pop() ?? '';
  const withoutExtension = lastPart.replace(/\.[^.]*$/, '');
  let base = withoutExtension
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');
  if (!base) base = 'document';
  base = base.slice(0, MAX_STORAGE_NAME_LENGTH - extension.length - 1).replace(/[._-]+$/g, '') || 'document';
  return `${base}.${extension}`;
}

const PROFILE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UPLOAD_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** `{profileId}/{uploadId}/{safe file name}`, the layout the storage policy accepts. */
export function buildStoragePath(profileId: string, uploadId: string, originalName: string, mimeType: string): string {
  if (!PROFILE_ID_PATTERN.test(profileId)) throw new Error('Invalid profile id for a storage path.');
  if (!UPLOAD_ID_PATTERN.test(uploadId)) throw new Error('Invalid upload id for a storage path.');
  return `${profileId}/${uploadId}/${storageFileName(originalName, mimeType)}`;
}

/** The name shown to the user: the picked name, trimmed, at most 255 characters. */
export function originalFileNameFor(fileName: string): string {
  const trimmed = fileName.trim();
  return (trimmed || 'document').slice(0, 255);
}
