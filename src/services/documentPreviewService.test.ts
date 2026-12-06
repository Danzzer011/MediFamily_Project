import { describe, expect, it } from '@jest/globals';

import type { CheckedFile } from '../models/documentViewer';
import { NATIVE_PDF_UNAVAILABLE_MESSAGE, createDocumentPreview, previewUnavailableReason } from './documentPreviewService';
import * as web from './documentPreviewService.web';

const png: CheckedFile = { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), mimeType: 'image/png', fileName: 'scan.png', kind: 'image' };
const pdf: CheckedFile = { bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), mimeType: 'application/pdf', fileName: 'report.pdf', kind: 'pdf' };

describe('documentPreviewService (Android and iOS)', () => {
  it('shows an image from memory only and forgets it on release', () => {
    const preview = createDocumentPreview(png);
    expect(preview.uri).toBe('data:image/png;base64,iVBORw==');
    expect(preview).toMatchObject({ kind: 'image', fileName: 'scan.png' });
    preview.release();
    expect(preview.uri).toBe('');
    preview.release(); // twice is safe
  });

  it('says before downloading that PDFs cannot be opened on a phone yet', () => {
    expect(previewUnavailableReason('application/pdf')).toBe(NATIVE_PDF_UNAVAILABLE_MESSAGE);
    expect(previewUnavailableReason('image/png')).toBeNull();
    expect(() => createDocumentPreview(pdf)).toThrow(NATIVE_PDF_UNAVAILABLE_MESSAGE);
  });
});

describe('documentPreviewService.web', () => {
  it('makes a temporary blob: URL from the exact bytes and revokes it once', async () => {
    // Jest runs the native URL polyfill, so the browser's blob: URL functions are stood in for here;
    // the real browser is covered by the web UI test.
    const made: Blob[] = [];
    const revoked: string[] = [];
    const urlApi = URL as unknown as { createObjectURL: (b: Blob) => string; revokeObjectURL: (u: string) => void };
    const original = { create: urlApi.createObjectURL, revoke: urlApi.revokeObjectURL };
    urlApi.createObjectURL = (blob: Blob) => {
      made.push(blob);
      return 'blob:http://localhost/synthetic-1';
    };
    urlApi.revokeObjectURL = (url: string) => void revoked.push(url);
    try {
      const preview = web.createDocumentPreview(pdf);
      expect(preview).toMatchObject({ kind: 'pdf', uri: 'blob:http://localhost/synthetic-1', mimeType: 'application/pdf', fileName: 'report.pdf' });
      expect(made[0].type).toBe('application/pdf');
      expect(Array.from(new Uint8Array(await made[0].arrayBuffer()))).toEqual(Array.from(pdf.bytes));
      preview.release();
      preview.release();
      expect(revoked).toEqual(['blob:http://localhost/synthetic-1']);
    } finally {
      urlApi.createObjectURL = original.create;
      urlApi.revokeObjectURL = original.revoke;
    }
  });

  it('can show every approved type in the browser', () => {
    expect(web.previewUnavailableReason()).toBeNull();
  });
});
