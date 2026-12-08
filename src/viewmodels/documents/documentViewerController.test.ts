import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { AppError } from '../../models/errors';
import { DAMAGED_FILE_MESSAGE, HEIC_NOT_SHOWN_MESSAGE, INCOMPLETE_FILE_MESSAGE, VIEW_UNSUPPORTED_MESSAGE, type CheckedFile, type DownloadedFile } from '../../models/documentViewer';
import type { MedicalDocument } from '../../models/MedicalDocument';
import { setDemoCurrentAccount } from '../../repositories/demo/demoDatabase';
import { demoDocumentRepository } from '../../repositories/demo/demoDocumentRepository';
import { OPEN_WITH_FAILED_MESSAGE, SHARING_UNAVAILABLE_MESSAGE } from '../../services/pdfCopyOpener';
import { DocumentViewerController, PREVIEW_FAILED_MESSAGE, type ExternalPdfOpener, type ViewerDependencies } from './documentViewerController';

jest.mock('../../repositories/demo/demoDatabase', () => ({
  ...jest.requireActual<typeof import('../../repositories/demo/demoDatabase')>('../../repositories/demo/demoDatabase'),
  demoRequest: () => Promise.resolve(),
}));

// Synthetic headers only; no real medical documents.
const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
const PDF_BYTES = Array.from('%PDF-1.4\n%synthetic\n', (c) => c.charCodeAt(0));
const HEIC_BYTES = [0, 0, 0, 24, ...Array.from('ftypheic', (c) => c.charCodeAt(0)), 0, 0, 0, 0];

function doc(id: string, mimeType: string, profileId = 'profile-a'): MedicalDocument {
  return {
    id,
    profileId,
    version: 1,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    title: `Synthetic ${id}`,
    category: 'scan',
    relevantDate: '2026-11-20',
    storagePath: `${profileId}/x/${id}`,
    originalFileName: `${id}.${mimeType === 'application/pdf' ? 'pdf' : 'png'}`,
    mimeType,
  } as MedicalDocument;
}
const pngDoc = doc('png-1', 'image/png');
const pdfDoc = doc('pdf-1', 'application/pdf');
const file = (bytes: number[], mimeType: string, fileName = 'f'): DownloadedFile => ({ bytes: new Uint8Array(bytes).buffer, mimeType, fileName });

type Deferred<T> = { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let created: { uri: string; released: number }[];
let download: jest.Mock<ViewerDependencies['download']>;
let unavailable: (mimeType: string) => string | null;
let controller: DocumentViewerController;

function makeController() {
  return new DocumentViewerController({
    download: (p, id) => download(p, id),
    createPreview: (checked: CheckedFile) => {
      const entry = { uri: `blob:test/${created.length + 1}`, released: 0 };
      created.push(entry);
      return { kind: checked.kind, uri: entry.uri, mimeType: checked.mimeType, fileName: checked.fileName, release: () => void entry.released++ };
    },
    unavailableReason: (m) => unavailable(m),
  });
}

beforeEach(() => {
  created = [];
  download = jest.fn<ViewerDependencies['download']>();
  unavailable = () => null;
  controller = makeController();
  controller.setScope('account-1/profile-a');
});

describe('successful viewing', () => {
  it('opens an image: loading, then ready with a preview of the downloaded bytes', async () => {
    const d = deferred<DownloadedFile>();
    download.mockReturnValueOnce(d.promise);
    const opening = controller.open(pngDoc);
    expect(controller.getState()).toEqual({ status: 'loading', documentId: 'png-1' });
    d.resolve(file(PNG_BYTES, 'image/png', 'png-1.png'));
    await opening;
    expect(download).toHaveBeenCalledWith('profile-a', 'png-1');
    expect(controller.getState()).toEqual({
      status: 'ready',
      documentId: 'png-1',
      preview: { kind: 'image', uri: 'blob:test/1', mimeType: 'image/png', fileName: 'png-1.png' },
    });
  });

  it('opens a PDF', async () => {
    download.mockResolvedValueOnce(file(PDF_BYTES, 'application/pdf', 'pdf-1.pdf'));
    await controller.open(pdfDoc);
    expect(controller.getState()).toMatchObject({ status: 'ready', preview: { kind: 'pdf', fileName: 'pdf-1.pdf' } });
  });

  it('notifies subscribers on every change', async () => {
    const seen: string[] = [];
    controller.subscribe(() => seen.push(controller.getState().status));
    download.mockResolvedValueOnce(file(PNG_BYTES, 'image/png'));
    await controller.open(pngDoc);
    controller.close();
    expect(seen).toEqual(['loading', 'ready', 'idle']);
  });
});

describe('errors', () => {
  it.each([
    ['revoked access or missing document', new AppError('not_found', 'This document no longer exists or you no longer have access to it.')],
    ['expired or signed-out session', new AppError('auth', 'Your session has ended. Please log in again.')],
    ['network failure', new AppError('offline', 'An internet connection is required to open this document.')],
    ['server failure', new AppError('unknown', 'The document could not be downloaded. Please try again.')],
  ])('shows the repository message for %s', async (_label, error) => {
    download.mockRejectedValueOnce(error);
    await controller.open(pngDoc);
    expect(controller.getState()).toEqual({ status: 'error', documentId: 'png-1', code: error.code, message: error.message });
    expect(created).toHaveLength(0);
  });

  it('shows a general message for an unexpected failure', async () => {
    download.mockRejectedValueOnce(new TypeError('boom'));
    await controller.open(pngDoc);
    expect(controller.getState()).toMatchObject({ status: 'error', code: 'unknown', message: 'The document could not be opened. Please try again.' });
  });

  it('refuses an unsupported MIME type from the server', async () => {
    download.mockResolvedValueOnce(file([0x47, 0x49, 0x46, 0x38], 'image/gif'));
    await controller.open(doc('gif', 'image/gif'));
    expect(controller.getState()).toMatchObject({ status: 'error', code: 'validation', message: VIEW_UNSUPPORTED_MESSAGE });
    expect(created).toHaveLength(0);
  });

  it('refuses an empty or damaged response and creates no preview', async () => {
    download.mockResolvedValueOnce(file([], 'image/png'));
    await controller.open(pngDoc);
    expect(controller.getState()).toMatchObject({ status: 'error', message: INCOMPLETE_FILE_MESSAGE });

    download.mockResolvedValueOnce(file(Array.from('<html>', (c) => c.charCodeAt(0)), 'image/png'));
    await controller.open(pngDoc);
    expect(controller.getState()).toMatchObject({ status: 'error', message: DAMAGED_FILE_MESSAGE });
    expect(created).toHaveLength(0);
  });

  it('reports a preview that cannot be created (e.g. temporary resource failure)', async () => {
    controller = new DocumentViewerController({
      download: async () => file(PNG_BYTES, 'image/png'),
      createPreview: () => {
        throw new Error('quota');
      },
      unavailableReason: () => null,
    });
    await controller.open(pngDoc);
    expect(controller.getState()).toMatchObject({ status: 'error', code: 'unknown', message: PREVIEW_FAILED_MESSAGE });
  });

  it('refuses a type this device cannot show before downloading anything', async () => {
    unavailable = (m) => (m === 'application/pdf' ? 'Not on phones yet.' : null);
    await controller.open(pdfDoc);
    expect(download).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({ status: 'error', code: 'validation', message: 'Not on phones yet.' });
  });

  it('turns an image the device cannot draw into an honest message and frees it', async () => {
    download.mockResolvedValueOnce(file(HEIC_BYTES, 'image/heic'));
    await controller.open(doc('heic', 'image/heic'));
    expect(controller.getState().status).toBe('ready');
    controller.imageFailed();
    expect(controller.getState()).toMatchObject({ status: 'error', code: 'validation', message: HEIC_NOT_SHOWN_MESSAGE });
    expect(created[0].released).toBe(1);
  });

  it('can try again after an error, asking the server again', async () => {
    download.mockRejectedValueOnce(new AppError('offline'));
    await controller.open(pngDoc);
    download.mockResolvedValueOnce(file(PNG_BYTES, 'image/png'));
    await controller.open(pngDoc);
    expect(download).toHaveBeenCalledTimes(2);
    expect(controller.getState().status).toBe('ready');
  });
});

describe('repeated and replaced openings', () => {
  it('ignores repeated taps while the same document is opening (one download)', async () => {
    const d = deferred<DownloadedFile>();
    download.mockReturnValueOnce(d.promise);
    const first = controller.open(pngDoc);
    const second = controller.open(pngDoc);
    const third = controller.open(pngDoc);
    d.resolve(file(PNG_BYTES, 'image/png'));
    await Promise.all([first, second, third]);
    expect(download).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(1);
  });

  it('downloads again on every new opening instead of reusing earlier bytes', async () => {
    download.mockResolvedValue(file(PNG_BYTES, 'image/png'));
    await controller.open(pngDoc);
    controller.close();
    await controller.open(pngDoc);
    expect(download).toHaveBeenCalledTimes(2);
  });

  it('drops the first result when another document is opened meanwhile', async () => {
    const slow = deferred<DownloadedFile>();
    download.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(file(PDF_BYTES, 'application/pdf'));
    const first = controller.open(pngDoc);
    await controller.open(pdfDoc);
    slow.resolve(file(PNG_BYTES, 'image/png'));
    await first;
    expect(controller.getState()).toMatchObject({ status: 'ready', documentId: 'pdf-1' });
    expect(created).toHaveLength(1); // no preview was ever made for the obsolete image
  });

  it('releases the previous preview when a new one replaces it', async () => {
    download.mockResolvedValue(file(PNG_BYTES, 'image/png'));
    await controller.open(pngDoc);
    await controller.open(doc('png-2', 'image/png'));
    expect(created.map((c) => c.released)).toEqual([1, 0]);
  });
});

describe('cleanup and obsolete responses', () => {
  it('releases the preview on close', async () => {
    download.mockResolvedValueOnce(file(PNG_BYTES, 'image/png'));
    await controller.open(pngDoc);
    controller.close();
    expect(created[0].released).toBe(1);
    expect(controller.getState()).toEqual({ status: 'idle' });
    controller.close(); // closing again is harmless
    expect(created[0].released).toBe(1);
  });

  it('ignores a download that finishes after the viewer was closed', async () => {
    const d = deferred<DownloadedFile>();
    download.mockReturnValueOnce(d.promise);
    const opening = controller.open(pngDoc);
    controller.close();
    d.resolve(file(PNG_BYTES, 'image/png'));
    await opening;
    expect(controller.getState()).toEqual({ status: 'idle' });
    expect(created).toHaveLength(0);
  });

  it('ignores a failure that arrives after the viewer was closed', async () => {
    const d = deferred<DownloadedFile>();
    download.mockReturnValueOnce(d.promise);
    const opening = controller.open(pngDoc);
    controller.close();
    d.reject(new AppError('offline'));
    await opening;
    expect(controller.getState()).toEqual({ status: 'idle' });
  });

  it('switching profile during a download closes the viewer and drops the result', async () => {
    const d = deferred<DownloadedFile>();
    download.mockReturnValueOnce(d.promise);
    const opening = controller.open(pngDoc);
    controller.setScope('account-1/profile-b');
    d.resolve(file(PNG_BYTES, 'image/png'));
    await opening;
    expect(controller.getState()).toEqual({ status: 'idle' });
    expect(created).toHaveLength(0);
  });

  it('logging out during a download closes the viewer and drops the result', async () => {
    const d = deferred<DownloadedFile>();
    download.mockReturnValueOnce(d.promise);
    const opening = controller.open(pngDoc);
    controller.setScope('signed-out/profile-a');
    d.resolve(file(PNG_BYTES, 'image/png'));
    await opening;
    expect(controller.getState()).toEqual({ status: 'idle' });
    expect(created).toHaveLength(0);
  });

  it('a different account frees what the previous account was viewing', async () => {
    download.mockResolvedValueOnce(file(PNG_BYTES, 'image/png'));
    await controller.open(pngDoc);
    controller.setScope('account-2/profile-a');
    expect(created[0].released).toBe(1);
    expect(controller.getState()).toEqual({ status: 'idle' });
  });

  it('keeps the viewer when the scope is set again unchanged', async () => {
    download.mockResolvedValueOnce(file(PNG_BYTES, 'image/png'));
    await controller.open(pngDoc);
    controller.setScope('account-1/profile-a');
    expect(controller.getState().status).toBe('ready');
  });
});

describe('demo mode', () => {
  beforeEach(() => {
    setDemoCurrentAccount('demo-account-daniel');
    controller = new DocumentViewerController({
      download: (p, id) => demoDocumentRepository.downloadFile(p, id),
      createPreview: (checked) => ({ kind: checked.kind, uri: 'blob:demo', mimeType: checked.mimeType, fileName: checked.fileName, release: () => undefined }),
      unavailableReason: () => null,
    });
  });

  it('says a made-up sample has no file instead of pretending to open it', async () => {
    await controller.open(doc('demo-document-1', 'image/jpeg', 'demo-profile-father'));
    expect(controller.getState()).toMatchObject({ status: 'error', code: 'not_found' });
  });

  it('refuses a profile the demo account cannot access', async () => {
    await controller.open(doc('demo-document-1', 'image/jpeg', 'demo-profile-grandmother'));
    expect(controller.getState().status).toBe('error');
  });
});

describe('Open PDF with… (phones)', () => {
  let opened: { bytes: number[]; current: boolean }[];
  let sheet: Deferred<'offered' | 'obsolete'> | null;
  let isAvailable: jest.Mock<ExternalPdfOpener['isAvailable']>;
  let openFails: unknown;

  beforeEach(() => {
    opened = [];
    sheet = null;
    openFails = null;
    isAvailable = jest.fn<ExternalPdfOpener['isAvailable']>(() => Promise.resolve(true));
    const openWith: ExternalPdfOpener = {
      isAvailable: () => isAvailable(),
      open: (checked, isCurrent) => {
        if (openFails) return Promise.reject(openFails);
        opened.push({ bytes: Array.from(checked.bytes), current: isCurrent() });
        if (!isCurrent()) return Promise.resolve('obsolete');
        sheet = deferred();
        return sheet.promise;
      },
    };
    controller = new DocumentViewerController({
      download: (p, id) => download(p, id),
      createPreview: () => {
        throw new Error('a PDF must not be shown in the app on a phone');
      },
      unavailableReason: () => null,
      openWith,
    });
    controller.setScope('account-1/profile-a');
  });

  it('downloads through the repository only after the tap, then hands the exact bytes to the share sheet', async () => {
    expect(download).not.toHaveBeenCalled();
    download.mockResolvedValueOnce(file(PDF_BYTES, 'application/pdf'));
    const opening = controller.open(pdfDoc);
    expect(controller.getState()).toEqual({ status: 'loading', documentId: 'pdf-1' });
    await new Promise((r) => setTimeout(r, 0));
    expect(download).toHaveBeenCalledWith('profile-a', 'pdf-1');
    expect(opened).toEqual([{ bytes: PDF_BYTES, current: true }]);
    expect(controller.getState()).toEqual({ status: 'handing-off', documentId: 'pdf-1' });
    sheet!.resolve('offered');
    await opening;
    expect(controller.getState()).toEqual({ status: 'offered', documentId: 'pdf-1' });
  });

  it('checks the share sheet before downloading and explains when it is unavailable', async () => {
    isAvailable.mockResolvedValueOnce(false);
    await controller.open(pdfDoc);
    expect(download).not.toHaveBeenCalled();
    expect(controller.getState()).toEqual({ status: 'error', documentId: 'pdf-1', code: 'validation', message: SHARING_UNAVAILABLE_MESSAGE });
  });

  it('refuses a damaged or mismatched PDF before anything is written', async () => {
    download.mockResolvedValueOnce(file(PNG_BYTES, 'application/pdf'));
    await controller.open(pdfDoc);
    expect(opened).toEqual([]);
    expect(controller.getState()).toMatchObject({ status: 'error', message: DAMAGED_FILE_MESSAGE });
  });

  it('shows download errors (e.g. expired session) and lets the person try again', async () => {
    download.mockRejectedValueOnce(new AppError('auth', 'Your session has ended. Please log in again.'));
    await controller.open(pdfDoc);
    expect(controller.getState()).toMatchObject({ status: 'error', code: 'auth' });
    download.mockResolvedValueOnce(file(PDF_BYTES, 'application/pdf'));
    const again = controller.open(pdfDoc);
    await new Promise((r) => setTimeout(r, 0));
    sheet!.resolve('offered');
    await again;
    expect(controller.getState().status).toBe('offered');
  });

  it('reports a share-sheet failure', async () => {
    openFails = new Error('activity not found');
    download.mockResolvedValueOnce(file(PDF_BYTES, 'application/pdf'));
    await controller.open(pdfDoc);
    expect(controller.getState()).toMatchObject({ status: 'error', code: 'unknown', message: OPEN_WITH_FAILED_MESSAGE });
  });

  it('ignores repeated taps while downloading and while the share sheet is up (one download, one hand-off)', async () => {
    download.mockResolvedValue(file(PDF_BYTES, 'application/pdf'));
    const first = controller.open(pdfDoc);
    void controller.open(pdfDoc);
    await new Promise((r) => setTimeout(r, 0));
    void controller.open(pdfDoc);
    void controller.open(doc('pdf-2', 'application/pdf'));
    void controller.open(pngDoc);
    expect(download).toHaveBeenCalledTimes(1);
    expect(opened).toHaveLength(1);
    sheet!.resolve('offered');
    await first;
  });

  it('switching profile during the download hands nothing over', async () => {
    const d = deferred<DownloadedFile>();
    download.mockReturnValueOnce(d.promise);
    const opening = controller.open(pdfDoc);
    await new Promise((r) => setTimeout(r, 0));
    controller.setScope('account-1/profile-b');
    d.resolve(file(PDF_BYTES, 'application/pdf'));
    await opening;
    expect(opened).toEqual([]);
    expect(controller.getState()).toEqual({ status: 'idle' });
  });

  it('signing out during the download hands nothing over', async () => {
    const d = deferred<DownloadedFile>();
    download.mockReturnValueOnce(d.promise);
    const opening = controller.open(pdfDoc);
    await new Promise((r) => setTimeout(r, 0));
    controller.setScope('signed-out/profile-a');
    d.resolve(file(PDF_BYTES, 'application/pdf'));
    await opening;
    expect(opened).toEqual([]);
    expect(controller.getState()).toEqual({ status: 'idle' });
  });

  it('a session change while the availability check runs stops before downloading', async () => {
    const check = deferred<boolean>();
    isAvailable.mockReturnValueOnce(check.promise);
    const opening = controller.open(pdfDoc);
    controller.setScope('signed-out/profile-a');
    check.resolve(true);
    await opening;
    expect(download).not.toHaveBeenCalled();
  });

  it('a request closed before the hand-off is reported obsolete and leaves the viewer idle', async () => {
    const d = deferred<DownloadedFile>();
    download.mockReturnValueOnce(d.promise);
    const opening = controller.open(pdfDoc);
    await new Promise((r) => setTimeout(r, 0));
    controller.close();
    d.resolve(file(PDF_BYTES, 'application/pdf'));
    await opening;
    expect(controller.getState()).toEqual({ status: 'idle' });
  });

  it('a session change while the sheet is up ignores its result', async () => {
    download.mockResolvedValueOnce(file(PDF_BYTES, 'application/pdf'));
    const opening = controller.open(pdfDoc);
    await new Promise((r) => setTimeout(r, 0));
    controller.setScope('account-2/profile-a');
    sheet!.resolve('offered');
    await opening;
    expect(controller.getState()).toEqual({ status: 'idle' });
  });

  it('still shows images in the app on a phone', async () => {
    const images = new DocumentViewerController({
      download: (p, id) => download(p, id),
      createPreview: (checked) => ({ kind: checked.kind, uri: 'data:image/png;base64,x', mimeType: checked.mimeType, fileName: checked.fileName, release: () => undefined }),
      unavailableReason: () => null,
      openWith: { isAvailable: () => Promise.resolve(true), open: () => Promise.reject(new Error('not for images')) },
    });
    download.mockResolvedValueOnce(file(PNG_BYTES, 'image/png'));
    await images.open(pngDoc);
    expect(images.getState()).toMatchObject({ status: 'ready', preview: { kind: 'image' } });
  });
});
