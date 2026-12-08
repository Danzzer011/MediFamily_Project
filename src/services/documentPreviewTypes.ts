// Shared by documentPreviewService (Android and iOS) and documentPreviewService.web. Kept in a file
// with no platform variant: on web, "./documentPreviewService" resolves to the .web file itself.

/** Something on screen made from a download. `release` frees it; calling it twice is safe. */
export type DocumentPreview = { kind: 'image' | 'pdf'; uri: string; mimeType: string; fileName: string; release(): void };

export const NATIVE_PDF_UNAVAILABLE_MESSAGE =
  'Opening PDFs on a phone is not available in this version yet. The file is stored securely; open MediFamily in a web browser to read it.';
