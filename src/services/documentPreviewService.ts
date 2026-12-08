import { AppError } from '../models/errors';
import { bytesToBase64, type CheckedFile } from '../models/documentViewer';
import { NATIVE_PDF_UNAVAILABLE_MESSAGE, type DocumentPreview } from './documentPreviewTypes';

export { NATIVE_PDF_UNAVAILABLE_MESSAGE, type DocumentPreview } from './documentPreviewTypes';

// Android and iOS: shows a checked download without writing it to storage.
// Images become an in-memory data URI. A PDF is never shown in the app on a phone: the viewer
// passes it to another app instead ("Open PDF with…", pdfOpenWith.ts). The refusal below is only
// the fallback for a build without that step, and still applies before anything is downloaded.

/** Null when this device can show the type, otherwise the reason it cannot (checked before downloading). */
export function previewUnavailableReason(mimeType: string): string | null {
  return mimeType === 'application/pdf' ? NATIVE_PDF_UNAVAILABLE_MESSAGE : null;
}

export function createDocumentPreview(file: CheckedFile): DocumentPreview {
  if (file.kind === 'pdf') throw new AppError('validation', NATIVE_PDF_UNAVAILABLE_MESSAGE);
  let uri = `data:${file.mimeType};base64,${bytesToBase64(file.bytes)}`;
  return {
    kind: 'image',
    get uri() {
      return uri;
    },
    mimeType: file.mimeType,
    fileName: file.fileName,
    release() {
      uri = ''; // drops the only copy this service keeps
    },
  };
}
