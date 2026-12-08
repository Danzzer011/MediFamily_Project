import { useEffect, useState, useSyncExternalStore } from 'react';

import { useSession } from '../../context/SessionContext';
import type { MedicalDocument } from '../../models/MedicalDocument';
import { authRepository } from '../../repositories/authRepository';
import { documentRepository } from '../../repositories/documentRepository';
import { createDocumentPreview, previewUnavailableReason } from '../../services/documentPreviewService';
import { pdfOpener, startPdfCopyMaintenance } from '../../services/pdfOpenWith';
import { DocumentViewerController, type ViewerState } from './documentViewerController';

// ViewModel for viewing one medical document (FR07). The rules live in DocumentViewerController;
// this hook ties it to the screen: a new account (log out / log in) or another profile closes
// the viewer, and leaving the screen frees the preview.

// Phones: clears stale temporary PDF copies once per app start, and all of them on sign-out or a
// change of account (no-op on web). Runs when the documents pages load, which expo-router does
// at start-up.
startPdfCopyMaintenance((listener) => authRepository.onAccountChange(listener));

export function useDocumentViewer(profileId: string) {
  const { account } = useSession();
  const [controller] = useState(
    () =>
      new DocumentViewerController({
        // the bytes only ever come through the repository (Supabase: the download-document function)
        download: (pid, id) => documentRepository.downloadFile(pid, id),
        createPreview: createDocumentPreview,
        unavailableReason: previewUnavailableReason,
        openWith: pdfOpener,
      }),
  );

  useEffect(() => {
    controller.setScope(`${account?.id ?? 'signed-out'}/${profileId}`);
  }, [controller, account?.id, profileId]);

  useEffect(() => () => controller.close(), [controller]);

  const state: ViewerState = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);

  return {
    state,
    /** True on phones: PDFs are opened in another app ("Open PDF with…"), not shown here. */
    opensPdfInOtherApp: pdfOpener !== null,
    open: (document: MedicalDocument) => {
      void controller.open(document);
    },
    close: controller.close,
    imageFailed: controller.imageFailed,
  };
}
