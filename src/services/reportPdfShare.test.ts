import { describe, expect, it } from '@jest/globals';

import { PDF_COPY_LIFETIME_MS, createPdfCopyOpener, type PdfCopyStore } from './pdfCopyOpener';
import { shareReportPdf } from './reportPdfShare';

const PDF = new TextEncoder().encode('%PDF-1.4\n% synthetic report\n%%EOF\n') as Uint8Array<ArrayBuffer>;

function setup(share: (uri: string) => Promise<void> = async () => undefined) {
  const files = new Map<string, { bytes: Uint8Array; modifiedAt: number }>();
  const printed = new Set<string>();
  let time = 1_000_000;
  let id = 0;
  const store: PdfCopyStore = {
    list: () => [...files].map(([name, f]) => ({ name, modifiedAt: f.modifiedAt })),
    write: (name, bytes) => {
      files.set(name, { bytes, modifiedAt: time });
      return 'file:///private/' + name;
    },
    read: (name) => files.get(name)!.bytes,
    remove: (name) => {
      files.delete(name);
    },
  };
  const opener = createPdfCopyOpener({
    store,
    sheet: { isAvailable: async () => true, share: (uri) => share(uri) },
    newId: () => '00000000-0000-4000-8000-' + String(++id).padStart(12, '0'),
    now: () => time,
  });
  const deps = {
    print: async () => {
      printed.add('file:///print/report.pdf');
      return { uri: 'file:///print/report.pdf' };
    },
    readBytes: async () => PDF,
    remove: (uri: string) => {
      printed.delete(uri);
    },
    opener,
  };
  return { files, printed, opener, deps, advance: (ms: number) => (time += ms) };
}

describe('shareReportPdf', () => {
  it('removes the printer file and keeps the shared copy while the receiving app may read it', async () => {
    const t = setup();
    await expect(shareReportPdf(t.deps, () => true)).resolves.toBe('offered');
    expect(t.printed.size).toBe(0);
    expect(t.files.size).toBe(1);
  });

  it('removes the shared copy after its lifetime, and at once on sign-out', async () => {
    const t = setup();
    await shareReportPdf(t.deps, () => true);
    expect(t.opener.cleanUp(PDF_COPY_LIFETIME_MS)).toBe(0);
    t.advance(PDF_COPY_LIFETIME_MS);
    expect(t.opener.cleanUp(PDF_COPY_LIFETIME_MS)).toBe(1);

    await shareReportPdf(t.deps, () => true);
    expect(t.opener.cleanUp(0)).toBe(1);
    expect(t.files.size).toBe(0);
  });

  it('leaves nothing behind when sharing fails', async () => {
    const t = setup(async () => {
      throw new Error('no app');
    });
    await expect(shareReportPdf(t.deps, () => true)).rejects.toThrow();
    expect(t.printed.size).toBe(0);
    expect(t.files.size).toBe(0);
  });

  it('shares nothing when the page was closed meanwhile', async () => {
    let shared = false;
    const t = setup(async () => {
      shared = true;
    });
    await expect(shareReportPdf(t.deps, () => false)).resolves.toBe('obsolete');
    expect(shared).toBe(false);
    expect(t.files.size).toBe(0);
  });

  it('removes the printer file when it cannot be read', async () => {
    const t = setup();
    const deps = { ...t.deps, readBytes: async () => Promise.reject(new Error('unreadable')) };
    await expect(shareReportPdf(deps, () => true)).rejects.toThrow('unreadable');
    expect(t.printed.size).toBe(0);
  });
});
