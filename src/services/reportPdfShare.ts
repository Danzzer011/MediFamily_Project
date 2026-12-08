import type { PdfCopyOpener, PdfOpenOutcome } from './pdfCopyOpener';

// Shares a generated report PDF without leaving health data behind. The printer's own file is removed
// as soon as its bytes are read; the shared copy goes through the same short-lived private folder as
// opened documents (pdfCopyOpener.ts): it is not deleted while the receiving app may still read it,
// and is removed later, at the next app start, and when the account signs out or changes.
export async function shareReportPdf(
  deps: {
    print: () => Promise<{ uri: string }>;
    readBytes: (uri: string) => Promise<Uint8Array<ArrayBuffer>>;
    remove: (uri: string) => void;
    opener: Pick<PdfCopyOpener, 'open'>;
  },
  isCurrent: () => boolean,
): Promise<PdfOpenOutcome> {
  const { uri } = await deps.print();
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await deps.readBytes(uri);
  } finally {
    try {
      deps.remove(uri);
    } catch {
      // the system clears its cache folder eventually
    }
  }
  return deps.opener.open({ bytes, mimeType: 'application/pdf', fileName: 'symptom-report.pdf', kind: 'pdf' }, isCurrent);
}
