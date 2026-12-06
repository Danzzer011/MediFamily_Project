import { AppError, type AppErrorCode } from '../../models/errors';
import { checkDownloadedFile, imageNotShownMessage, type CheckedFile, type DownloadedFile } from '../../models/documentViewer';
import { isPdf, type MedicalDocument } from '../../models/MedicalDocument';
import { OPEN_WITH_FAILED_MESSAGE, SHARING_UNAVAILABLE_MESSAGE } from '../../services/pdfCopyOpener';

// Opens one document at a time for viewing (FR07). No React here, so every rule can be unit tested.
//
// - Each opening asks the repository again, so access is checked again on the server; nothing
//   downloaded earlier is reused.
// - A tap while the same document is already opening is ignored (no second download).
// - A token marks the current request. Closing, opening another document, or a change of
//   account or profile makes older requests obsolete: their result is dropped, and a preview
//   made for them is released at once.
// - The preview (a blob: URL on web, an in-memory image on phones) is released on close, on
//   replacement, on scope change and when the screen goes away.
// - Phones have no PDF viewer of their own: with `openWith`, a PDF is downloaded only after the
//   person taps "Open PDF with…", and then offered to the app they choose in the share sheet.
//   While the sheet is up every other tap is ignored.

export type ViewerPreview = { kind: 'image' | 'pdf'; uri: string; mimeType: string; fileName: string };

export type ViewerState =
  | { status: 'idle' }
  | { status: 'loading'; documentId: string }
  | { status: 'ready'; documentId: string; preview: ViewerPreview }
  /** The PDF is being offered in the system share sheet. */
  | { status: 'handing-off'; documentId: string }
  /** The share sheet closed (the person may or may not have picked an app). */
  | { status: 'offered'; documentId: string }
  | { status: 'error'; documentId: string; code: AppErrorCode; message: string };

type ReleasablePreview = ViewerPreview & { release(): void };

export type ViewerDependencies = {
  download(profileId: string, documentId: string): Promise<DownloadedFile>;
  createPreview(file: CheckedFile): ReleasablePreview;
  /** Null when this device can show the type; otherwise why not. Asked before downloading. */
  unavailableReason(mimeType: string): string | null;
  /** Phones only: hands a checked PDF to another app ("Open PDF with…"). */
  openWith?: ExternalPdfOpener | null;
};

export type ExternalPdfOpener = {
  isAvailable(): Promise<boolean>;
  /** Resolves 'obsolete' (and hands nothing over) when `isCurrent()` is false just before the sheet. */
  open(file: CheckedFile, isCurrent: () => boolean): Promise<'offered' | 'obsolete'>;
};

const IDLE: ViewerState = { status: 'idle' };
export const PREVIEW_FAILED_MESSAGE = 'The document could not be prepared for viewing on this device.';
export const OPEN_FAILED_MESSAGE = 'The document could not be opened. Please try again.';

// Repository errors already carry a clear message (e.g. "Your session has ended…").
function messageFor(error: unknown): { code: AppErrorCode; message: string } {
  if (error instanceof AppError) return { code: error.code, message: error.message };
  return { code: 'unknown', message: OPEN_FAILED_MESSAGE };
}

export class DocumentViewerController {
  private state: ViewerState = IDLE;
  private listeners = new Set<() => void>();
  private token = 0;
  private preview: ReleasablePreview | null = null;
  private scope = '';

  constructor(private readonly deps: ViewerDependencies) {}

  getState = (): ViewerState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The signed-in account and the profile on screen. Any change closes the viewer. */
  setScope = (scope: string): void => {
    if (scope === this.scope) return;
    this.scope = scope;
    this.close();
  };

  open = async (document: MedicalDocument): Promise<void> => {
    if (this.state.status === 'handing-off') return; // the share sheet is up
    if (this.state.status === 'loading' && this.state.documentId === document.id) return; // repeated tap

    const token = ++this.token;
    this.releasePreview();

    const openWith = this.deps.openWith;
    if (openWith && isPdf(document)) {
      await this.openWithApp(document, token, openWith);
      return;
    }

    const unavailable = this.deps.unavailableReason(document.mimeType);
    if (unavailable) {
      this.set({ status: 'error', documentId: document.id, code: 'validation', message: unavailable });
      return;
    }

    this.set({ status: 'loading', documentId: document.id });

    let file: DownloadedFile;
    try {
      file = await this.deps.download(document.profileId, document.id);
    } catch (error) {
      if (token !== this.token) return; // obsolete: closed, replaced or another account/profile
      this.set({ status: 'error', documentId: document.id, ...messageFor(error) });
      return;
    }
    if (token !== this.token) return; // the bytes are dropped without being shown

    let checked: CheckedFile;
    try {
      checked = checkDownloadedFile(file, document.mimeType);
    } catch (error) {
      this.set({ status: 'error', documentId: document.id, ...messageFor(error) });
      return;
    }

    let preview: ReleasablePreview;
    try {
      preview = this.deps.createPreview(checked);
    } catch (error) {
      const problem = error instanceof AppError ? messageFor(error) : { code: 'unknown' as const, message: PREVIEW_FAILED_MESSAGE };
      this.set({ status: 'error', documentId: document.id, ...problem });
      return;
    }
    if (token !== this.token) {
      preview.release();
      return;
    }
    this.preview = preview;
    this.set({
      status: 'ready',
      documentId: document.id,
      preview: { kind: preview.kind, uri: preview.uri, mimeType: preview.mimeType, fileName: preview.fileName },
    });
  };

  private async openWithApp(document: MedicalDocument, token: number, opener: ExternalPdfOpener): Promise<void> {
    const documentId = document.id;
    this.set({ status: 'loading', documentId });

    // checked before downloading, so nothing is fetched for a phone that cannot pass it on
    const available = await opener.isAvailable();
    if (token !== this.token) return;
    if (!available) {
      this.set({ status: 'error', documentId, code: 'validation', message: SHARING_UNAVAILABLE_MESSAGE });
      return;
    }

    let checked: CheckedFile;
    try {
      const file = await this.deps.download(document.profileId, documentId);
      if (token !== this.token) return; // obsolete: dropped without being written
      checked = checkDownloadedFile(file, document.mimeType);
    } catch (error) {
      if (token !== this.token) return;
      this.set({ status: 'error', documentId, ...messageFor(error) });
      return;
    }

    this.set({ status: 'handing-off', documentId });
    let outcome: 'offered' | 'obsolete';
    try {
      outcome = await opener.open(checked, () => token === this.token);
    } catch (error) {
      if (token !== this.token) return;
      const problem = error instanceof AppError ? messageFor(error) : { code: 'unknown' as const, message: OPEN_WITH_FAILED_MESSAGE };
      this.set({ status: 'error', documentId, ...problem });
      return;
    }
    if (outcome === 'obsolete' || token !== this.token) return;
    this.set({ status: 'offered', documentId });
  }

  /** The image downloaded fine but this device could not draw it (e.g. HEIC in most browsers). */
  imageFailed = (): void => {
    if (this.state.status !== 'ready') return;
    const { documentId, preview } = this.state;
    this.token++;
    this.releasePreview();
    this.set({ status: 'error', documentId, code: 'validation', message: imageNotShownMessage(preview.mimeType) });
  };

  /** Closes the viewer: ignores any download still running and frees the preview. */
  close = (): void => {
    this.token++;
    this.releasePreview();
    if (this.state.status !== 'idle') this.set(IDLE);
  };

  private releasePreview(): void {
    const current = this.preview;
    this.preview = null;
    current?.release();
  }

  private set(next: ViewerState): void {
    this.state = next;
    this.listeners.forEach((listener) => listener());
  }
}
