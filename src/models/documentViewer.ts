import { AppError } from './errors';
import { MAX_DOCUMENT_BYTES, isSupportedFileType, normaliseMimeType, type SupportedFileType } from './MedicalDocument';

// Rules for showing a downloaded document (FR07). Pure functions, no platform code.

export type ViewerKind = 'image' | 'pdf';

/** The bytes the download returned, with their type and name. Same shape as the repository's DocumentFile. */
export type DownloadedFile = { bytes: ArrayBuffer; mimeType: string; fileName: string };

/** A downloaded file that passed every check and can be shown. */
export type CheckedFile = { bytes: Uint8Array<ArrayBuffer>; mimeType: SupportedFileType; fileName: string; kind: ViewerKind };

export const INCOMPLETE_FILE_MESSAGE = 'The document could not be downloaded completely. Please try again.';
export const DAMAGED_FILE_MESSAGE = 'This file appears to be damaged, so it cannot be shown.';
export const VIEW_UNSUPPORTED_MESSAGE = 'This file type cannot be shown in MediFamily.';
export const HEIC_NOT_SHOWN_MESSAGE =
  'This device or browser cannot display HEIC photos. The file is stored safely; open it on a device that supports HEIC, such as an iPhone.';
export const IMAGE_NOT_SHOWN_MESSAGE = 'This image could not be displayed. The file may be damaged.';

const HEIC_BRANDS = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'];

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let text = '';
  for (let i = start; i < start + length && i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  return text;
}

/** The supported type the file's first bytes show, or null when they match none. */
export function detectFileType(bytes: Uint8Array): SupportedFileType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (bytes.length >= 5 && ascii(bytes, 0, 5) === '%PDF-') return 'application/pdf';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp';
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === 'ftyp' && HEIC_BRANDS.includes(ascii(bytes, 8, 4))) return 'image/heic';
  return null;
}

/**
 * Checks a download before anything shows it: not empty, at most 10 MiB, a supported type that
 * matches the document's saved type, and bytes that really are that type.
 * Throws `AppError('validation')` for a type that cannot be shown and `AppError('unknown')` for
 * an incomplete or damaged file.
 */
export function checkDownloadedFile(file: DownloadedFile | null | undefined, expectedMimeType: string): CheckedFile {
  if (!file || !(file.bytes instanceof ArrayBuffer) || file.bytes.byteLength === 0) {
    throw new AppError('unknown', INCOMPLETE_FILE_MESSAGE);
  }
  if (file.bytes.byteLength > MAX_DOCUMENT_BYTES) throw new AppError('unknown', DAMAGED_FILE_MESSAGE);

  const mimeType = normaliseMimeType(typeof file.mimeType === 'string' ? file.mimeType : '');
  if (!isSupportedFileType(mimeType)) throw new AppError('validation', VIEW_UNSUPPORTED_MESSAGE);
  // the type the server sent must be the type that was saved for this document
  if (mimeType !== normaliseMimeType(expectedMimeType)) throw new AppError('unknown', DAMAGED_FILE_MESSAGE);

  const bytes = new Uint8Array(file.bytes);
  if (detectFileType(bytes) !== mimeType) throw new AppError('unknown', DAMAGED_FILE_MESSAGE);

  const supported = mimeType as SupportedFileType;
  return { bytes, mimeType: supported, fileName: file.fileName, kind: supported === 'application/pdf' ? 'pdf' : 'image' };
}

/** The message to show when an image downloaded fine but this device could not draw it. */
export function imageNotShownMessage(mimeType: string): string {
  return normaliseMimeType(mimeType) === 'image/heic' ? HEIC_NOT_SHOWN_MESSAGE : IMAGE_NOT_SHOWN_MESSAGE;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard base64 (with padding), for an in-memory data URI. */
export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  let chunk = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    chunk +=
      BASE64_ALPHABET[(triple >> 18) & 63] +
      BASE64_ALPHABET[(triple >> 12) & 63] +
      (i + 1 < bytes.length ? BASE64_ALPHABET[(triple >> 6) & 63] : '=') +
      (i + 2 < bytes.length ? BASE64_ALPHABET[triple & 63] : '=');
    if (chunk.length >= 8192) {
      parts.push(chunk);
      chunk = '';
    }
  }
  parts.push(chunk);
  return parts.join('');
}
