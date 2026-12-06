import type { CheckedFile } from '../models/documentViewer';
import type { DocumentPreview } from './documentPreviewTypes';

// Web: shows a checked download through a temporary blob: URL made from the authorised bytes.
// The URL only works inside this tab and is revoked as soon as the viewer lets it go.
// No external viewer, no upload anywhere: the browser's own image and PDF viewers draw it.

export { NATIVE_PDF_UNAVAILABLE_MESSAGE, type DocumentPreview } from './documentPreviewTypes';

export function previewUnavailableReason(): string | null {
  return null;
}

export function createDocumentPreview(file: CheckedFile): DocumentPreview {
  const blob = new Blob([file.bytes], { type: file.mimeType });
  const uri = URL.createObjectURL(blob);
  let released = false;
  return {
    kind: file.kind,
    uri,
    mimeType: file.mimeType,
    fileName: file.fileName,
    release() {
      if (released) return;
      released = true;
      URL.revokeObjectURL(uri);
    },
  };
}
