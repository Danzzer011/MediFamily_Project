import { AppError } from '../models/errors';
import { DAMAGED_FILE_MESSAGE, detectFileType, type CheckedFile } from '../models/documentViewer';
import { MAX_DOCUMENT_BYTES } from '../models/MedicalDocument';

// "Open PDF with…" on Android and iOS. MediFamily has no PDF viewer of its own, so a checked PDF
// is written to a short-lived copy in the app's private cache folder and offered to the apps the
// person picks in the system share sheet. No React and no native module here: the file store and
// the share sheet are passed in, so every rule can be unit tested (see pdfOpenWith.ts for the real
// expo-file-system and expo-sharing wiring).
//
// Cleanup: a copy is NOT deleted as soon as the share sheet closes, because the chosen app may
// still be reading it. Copies older than PDF_COPY_LIFETIME_MS are removed before every new copy
// and at the next app start; all copies are removed when the account signs out or changes.
// Once another app has received the file, MediFamily cannot remove that app's own copy.

/** How long a copy may be needed by the app that received it before it counts as stale. */
export const PDF_COPY_LIFETIME_MS = 10 * 60 * 1000;
export const OPEN_WITH_TITLE = 'Open PDF with…';
export const SHARING_UNAVAILABLE_MESSAGE =
  'This phone cannot pass PDFs to another app. The file is stored securely; open MediFamily in a web browser to read it.';
export const PDF_COPY_FAILED_MESSAGE = 'The PDF could not be prepared on this phone. Please try again.';
export const OPEN_WITH_FAILED_MESSAGE = 'The PDF could not be passed to another app. Please try again.';

/** Only files named like this, in the app's own folder, are ever touched by cleanup. */
const COPY_NAME = /^medifamily-[0-9a-f-]{8,64}\.pdf$/i;

export type PdfCopyEntry = { name: string; modifiedAt: number | null };

/** The app-private folder holding the temporary copies. */
export type PdfCopyStore = {
  list(): PdfCopyEntry[];
  /** Writes a new file with exactly these bytes and returns its file:// URI. */
  write(name: string, bytes: Uint8Array): string;
  read(name: string): Uint8Array;
  remove(name: string): void;
};

export type PdfShareOptions = { mimeType: 'application/pdf'; UTI: 'com.adobe.pdf'; dialogTitle: string };

export type PdfShareSheet = {
  isAvailable(): Promise<boolean>;
  /** Resolves when the sheet is closed, whether or not an app was picked. */
  share(uri: string, options: PdfShareOptions): Promise<void>;
};

export type PdfOpenOutcome = 'offered' | 'obsolete';

export type PdfCopyOpener = {
  isAvailable(): Promise<boolean>;
  /** Writes the copy and shows the share sheet. `isCurrent` is asked once more just before it. */
  open(file: CheckedFile, isCurrent: () => boolean): Promise<PdfOpenOutcome>;
  /** Deletes MediFamily's copies older than `olderThanMs` (0 = all). Never throws. */
  cleanUp(olderThanMs: number): number;
};

export const PDF_SHARE_OPTIONS: PdfShareOptions = { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: OPEN_WITH_TITLE };

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function createPdfCopyOpener(deps: {
  store: PdfCopyStore;
  sheet: PdfShareSheet;
  newId: () => string;
  now?: () => number;
}): PdfCopyOpener {
  const { store, sheet, newId } = deps;
  const now = deps.now ?? Date.now;

  function removeQuietly(name: string): boolean {
    try {
      store.remove(name);
      return true;
    } catch {
      return false;
    }
  }

  function cleanUp(olderThanMs: number): number {
    let entries: PdfCopyEntry[];
    try {
      entries = store.list();
    } catch {
      return 0;
    }
    const cutoff = now() - olderThanMs;
    let removed = 0;
    for (const entry of entries) {
      if (!COPY_NAME.test(entry.name)) continue; // not ours
      const stale = olderThanMs <= 0 || entry.modifiedAt === null || entry.modifiedAt <= cutoff;
      if (stale && removeQuietly(entry.name)) removed++;
    }
    return removed;
  }

  return {
    async isAvailable() {
      try {
        return await sheet.isAvailable();
      } catch {
        return false;
      }
    },

    async open(file, isCurrent) {
      // checked again here, right before anything is written
      if (
        file.kind !== 'pdf' ||
        file.mimeType !== 'application/pdf' ||
        file.bytes.byteLength === 0 ||
        file.bytes.byteLength > MAX_DOCUMENT_BYTES ||
        detectFileType(file.bytes) !== 'application/pdf'
      ) {
        throw new AppError('unknown', DAMAGED_FILE_MESSAGE);
      }

      cleanUp(PDF_COPY_LIFETIME_MS);

      const name = `medifamily-${newId()}.pdf`;
      let uri: string;
      try {
        uri = store.write(name, file.bytes);
        if (!sameBytes(store.read(name), file.bytes)) throw new Error('copy differs');
      } catch {
        removeQuietly(name);
        throw new AppError('unknown', PDF_COPY_FAILED_MESSAGE);
      }

      if (!isCurrent()) {
        removeQuietly(name); // closed, signed out or switched profile meanwhile: nobody gets it
        return 'obsolete';
      }

      try {
        await sheet.share(uri, PDF_SHARE_OPTIONS);
      } catch {
        removeQuietly(name); // no app received it
        throw new AppError('unknown', OPEN_WITH_FAILED_MESSAGE);
      }
      // kept on purpose: the chosen app may still be reading it (removed by cleanUp later)
      return 'offered';
    },

    cleanUp,
  };
}
