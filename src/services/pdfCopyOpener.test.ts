import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { DAMAGED_FILE_MESSAGE, type CheckedFile } from '../models/documentViewer';
import { MAX_DOCUMENT_BYTES } from '../models/MedicalDocument';
import {
  OPEN_WITH_FAILED_MESSAGE,
  PDF_COPY_FAILED_MESSAGE,
  PDF_COPY_LIFETIME_MS,
  PDF_SHARE_OPTIONS,
  createPdfCopyOpener,
  type PdfCopyStore,
  type PdfShareSheet,
} from './pdfCopyOpener';

// Synthetic bytes only; no real medical documents.
const PDF_BYTES = new Uint8Array(Array.from('%PDF-1.4\n%synthetic test pdf\n%%EOF\n', (c) => c.charCodeAt(0)));
const pdf = (bytes = PDF_BYTES): CheckedFile => ({ bytes: bytes as Uint8Array<ArrayBuffer>, mimeType: 'application/pdf', fileName: 'report.pdf', kind: 'pdf' });

const NOW = 1_800_000_000_000;
type Entry = { bytes: Uint8Array; modifiedAt: number | null };

let files: Map<string, Entry>;
let writes: string[];
let corruptOnWrite: boolean;
let failWrite: boolean;
let shared: { uri: string; options: unknown }[];
let shareResult: () => Promise<void>;
let available: () => Promise<boolean>;
let ids: string[];

const store: PdfCopyStore = {
  list: () => Array.from(files, ([name, e]) => ({ name, modifiedAt: e.modifiedAt })),
  write(name, bytes) {
    writes.push(name);
    if (failWrite) throw new Error('disk full');
    const copy = new Uint8Array(bytes);
    if (corruptOnWrite) copy[copy.length - 1] ^= 0xff;
    files.set(name, { bytes: copy, modifiedAt: NOW });
    return `file:///cache/medifamily-pdf-open/${name}`;
  },
  read(name) {
    const e = files.get(name);
    if (!e) throw new Error('missing');
    return e.bytes;
  },
  remove(name) {
    files.delete(name);
  },
};
const sheet: PdfShareSheet = {
  isAvailable: () => available(),
  share(uri, options) {
    shared.push({ uri, options });
    return shareResult();
  },
};

function makeOpener() {
  let n = 0;
  return createPdfCopyOpener({ store, sheet, newId: () => ids[n++] ?? `0000000${n}-0000-4000-8000-000000000000`, now: () => NOW });
}

beforeEach(() => {
  files = new Map();
  writes = [];
  corruptOnWrite = false;
  failWrite = false;
  shared = [];
  shareResult = () => Promise.resolve();
  available = () => Promise.resolve(true);
  ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
});

describe('opening a PDF in another app', () => {
  it('writes a uniquely named private copy with the exact bytes and offers it with PDF options', async () => {
    const opener = makeOpener();
    await expect(opener.open(pdf(), () => true)).resolves.toBe('offered');

    const name = 'medifamily-11111111-1111-4111-8111-111111111111.pdf';
    expect(Array.from(files.keys())).toEqual([name]);
    expect(Array.from(files.get(name)!.bytes)).toEqual(Array.from(PDF_BYTES));
    expect(shared).toEqual([{ uri: `file:///cache/medifamily-pdf-open/${name}`, options: PDF_SHARE_OPTIONS }]);
    expect(PDF_SHARE_OPTIONS).toEqual({ mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: 'Open PDF with…' });
  });

  it('keeps the copy after the sheet closes, because the chosen app may still be reading it', async () => {
    const opener = makeOpener();
    await opener.open(pdf(), () => true);
    expect(files.size).toBe(1);
  });

  it('gives every opening its own file name, never the original file name', async () => {
    const opener = makeOpener();
    await opener.open(pdf(), () => true);
    await opener.open(pdf(), () => true);
    expect(writes).toEqual(['medifamily-11111111-1111-4111-8111-111111111111.pdf', 'medifamily-22222222-2222-4222-8222-222222222222.pdf']);
    expect(writes.join()).not.toContain('report');
  });

  it('checks type, signature and size again before writing anything', async () => {
    const opener = makeOpener();
    const png: CheckedFile = { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), mimeType: 'image/png', fileName: 'x.png', kind: 'image' };
    const fakePdf = pdf(new Uint8Array(Array.from('<html>not a pdf', (c) => c.charCodeAt(0))));
    const huge = new Uint8Array(MAX_DOCUMENT_BYTES + 1);
    huge.set(PDF_BYTES);
    for (const bad of [png, fakePdf, pdf(new Uint8Array(0)), pdf(huge)]) {
      await expect(opener.open(bad, () => true)).rejects.toMatchObject({ code: 'unknown', message: DAMAGED_FILE_MESSAGE });
    }
    expect(writes).toEqual([]);
    expect(shared).toEqual([]);
  });

  it('reports a copy that cannot be written and leaves nothing behind', async () => {
    failWrite = true;
    await expect(makeOpener().open(pdf(), () => true)).rejects.toMatchObject({ message: PDF_COPY_FAILED_MESSAGE });
    expect(files.size).toBe(0);
    expect(shared).toEqual([]);
  });

  it('deletes a copy whose bytes differ from the download and offers nothing', async () => {
    corruptOnWrite = true;
    await expect(makeOpener().open(pdf(), () => true)).rejects.toMatchObject({ message: PDF_COPY_FAILED_MESSAGE });
    expect(files.size).toBe(0);
    expect(shared).toEqual([]);
  });

  it('hands nothing over when the request became obsolete (closed, signed out, other profile)', async () => {
    await expect(makeOpener().open(pdf(), () => false)).resolves.toBe('obsolete');
    expect(files.size).toBe(0);
    expect(shared).toEqual([]);
  });

  it('removes the copy when the share sheet fails, since no app received it', async () => {
    shareResult = () => Promise.reject(new Error('activity not found'));
    await expect(makeOpener().open(pdf(), () => true)).rejects.toMatchObject({ code: 'unknown', message: OPEN_WITH_FAILED_MESSAGE });
    expect(files.size).toBe(0);
  });

  it('treats a dismissed sheet (no app picked) as a normal close', async () => {
    shareResult = () => Promise.resolve(); // expo-sharing resolves the same way on cancel
    await expect(makeOpener().open(pdf(), () => true)).resolves.toBe('offered');
  });
});

describe('share sheet availability', () => {
  it('reports what the platform says, and false when the check itself fails', async () => {
    await expect(makeOpener().isAvailable()).resolves.toBe(true);
    available = () => Promise.resolve(false);
    await expect(makeOpener().isAvailable()).resolves.toBe(false);
    available = () => Promise.reject(new Error('no module'));
    await expect(makeOpener().isAvailable()).resolves.toBe(false);
  });
});

describe('cleanup of temporary copies', () => {
  const ours = (id: string) => `medifamily-${id}-0000-4000-8000-000000000000.pdf`;

  beforeEach(() => {
    files.set(ours('aaaaaaaa'), { bytes: PDF_BYTES, modifiedAt: NOW - PDF_COPY_LIFETIME_MS - 1 }); // stale
    files.set(ours('bbbbbbbb'), { bytes: PDF_BYTES, modifiedAt: NOW - 1000 }); // still in use
    files.set(ours('cccccccc'), { bytes: PDF_BYTES, modifiedAt: null }); // unknown age: stale
    files.set('someone-else.pdf', { bytes: PDF_BYTES, modifiedAt: 0 }); // not ours: never touched
  });

  it('removes only MediFamily copies older than their lifetime', () => {
    expect(makeOpener().cleanUp(PDF_COPY_LIFETIME_MS)).toBe(2);
    expect(Array.from(files.keys()).sort()).toEqual([ours('bbbbbbbb'), 'someone-else.pdf'].sort());
  });

  it('removes every MediFamily copy on sign-out (0 = all)', () => {
    expect(makeOpener().cleanUp(0)).toBe(3);
    expect(Array.from(files.keys())).toEqual(['someone-else.pdf']);
  });

  it('sweeps stale copies before writing a new one', async () => {
    await makeOpener().open(pdf(), () => true);
    expect(files.has(ours('aaaaaaaa'))).toBe(false);
    expect(files.has(ours('bbbbbbbb'))).toBe(true);
  });

  it('never throws, even when the folder cannot be read or a file cannot be removed', () => {
    const broken = createPdfCopyOpener({
      store: { ...store, list: () => { throw new Error('no folder'); } },
      sheet,
      newId: () => 'x',
    });
    expect(broken.cleanUp(0)).toBe(0);

    const remove = jest.fn((name: string) => {
      if (name === ours('aaaaaaaa')) throw new Error('busy');
      files.delete(name);
    });
    const stubborn = createPdfCopyOpener({ store: { ...store, remove }, sheet, newId: () => 'x', now: () => NOW });
    expect(stubborn.cleanUp(0)).toBe(2);
    expect(files.has(ours('aaaaaaaa'))).toBe(true);
  });
});
