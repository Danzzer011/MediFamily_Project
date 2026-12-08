import type { PdfCopyOpener } from './pdfCopyOpener';

// Web: the browser shows PDFs itself (documentPreviewService.web), so there is no "Open with"
// step and nothing is ever written to disk.

export const PDF_COPY_FOLDER = 'medifamily-pdf-open';

export const pdfOpener: PdfCopyOpener | null = null;

export function startPdfCopyMaintenance(_onAccountChange: (listener: (account: { id: string } | null) => void) => () => void): void {
  // nothing to clean up on web
}
