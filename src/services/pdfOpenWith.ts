import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { PDF_COPY_LIFETIME_MS, createPdfCopyOpener, type PdfCopyOpener, type PdfCopyStore } from './pdfCopyOpener';

// Android and iOS wiring for "Open PDF with…": the temporary copies live in a folder of the app's
// own cache directory (private to MediFamily, never shared or public storage), and the system
// share sheet (expo-sharing) hands a copy to the app the person picks. See pdfCopyOpener.ts.

export const PDF_COPY_FOLDER = 'medifamily-pdf-open';

function folder(): Directory {
  return new Directory(Paths.cache, PDF_COPY_FOLDER);
}

export const pdfCopyStore: PdfCopyStore = {
  list() {
    const dir = folder();
    if (!dir.exists) return [];
    return dir
      .list()
      .filter((entry): entry is File => entry instanceof File)
      .map((file) => ({ name: file.name, modifiedAt: file.modificationTime }));
  },
  write(name, bytes) {
    const dir = folder();
    if (!dir.exists) dir.create({ intermediates: true });
    const file = new File(dir, name);
    file.create();
    file.write(bytes);
    return file.uri;
  },
  read(name) {
    return new File(folder(), name).bytesSync();
  },
  remove(name) {
    const file = new File(folder(), name);
    if (file.exists) file.delete();
  },
};

/** Null where the platform has no "Open with" step (web shows PDFs itself). */
export const pdfOpener: PdfCopyOpener | null = createPdfCopyOpener({
  store: pdfCopyStore,
  sheet: {
    isAvailable: () => Sharing.isAvailableAsync(),
    share: (uri, options) => Sharing.shareAsync(uri, options),
  },
  newId: () => Crypto.randomUUID(),
});

type AccountListener = (account: { id: string } | null) => void;
let maintenanceStarted = false;

/**
 * Runs once per app start: removes copies left over from earlier runs that are past their
 * lifetime, then removes every copy whenever the account signs out or another account signs in.
 */
export function startPdfCopyMaintenance(onAccountChange: (listener: AccountListener) => () => void): void {
  if (maintenanceStarted || !pdfOpener) return;
  maintenanceStarted = true;
  const opener = pdfOpener;
  opener.cleanUp(PDF_COPY_LIFETIME_MS);
  let lastAccountId: string | null | undefined;
  onAccountChange((account) => {
    const id = account?.id ?? null;
    if (id === null || (lastAccountId !== undefined && id !== lastAccountId)) opener.cleanUp(0);
    lastAccountId = id;
  });
}
