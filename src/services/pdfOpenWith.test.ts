import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { CheckedFile } from '../models/documentViewer';
import * as web from './pdfOpenWith.web';

// The real expo-file-system / expo-sharing wiring, run against in-memory stand-ins of those modules
// (Jest has no phone file system). Device behaviour itself is not covered here.

type MockEntry = { bytes: Uint8Array; modificationTime: number | null };
const mockFs = { files: new Map<string, MockEntry>(), dirs: new Set<string>(['file:///cache']) };
const mockSharing = {
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  shareAsync: jest.fn((_uri: string, _options?: object) => Promise.resolve()),
};
let mockUuid = 0;

jest.mock('expo-crypto', () => ({ randomUUID: () => `00000000-0000-4000-8000-${String(++mockUuid).padStart(12, '0')}` }));
jest.mock('expo-sharing', () => mockSharing);
jest.mock('expo-file-system', () => {
  const join = (parent: { uri: string } | string, name: string) => `${typeof parent === 'string' ? parent : parent.uri}/${name}`;
  class File {
    uri: string;
    constructor(parent: { uri: string }, name: string) {
      this.uri = join(parent, name);
    }
    get name() {
      return this.uri.slice(this.uri.lastIndexOf('/') + 1);
    }
    get exists() {
      return mockFs.files.has(this.uri);
    }
    get modificationTime() {
      return mockFs.files.get(this.uri)?.modificationTime ?? null;
    }
    create() {
      if (mockFs.files.has(this.uri)) throw new Error('exists');
      if (!mockFs.dirs.has(this.uri.slice(0, this.uri.lastIndexOf('/')))) throw new Error('no folder');
      mockFs.files.set(this.uri, { bytes: new Uint8Array(0), modificationTime: Date.now() });
    }
    write(bytes: Uint8Array) {
      mockFs.files.set(this.uri, { bytes: new Uint8Array(bytes), modificationTime: Date.now() });
    }
    bytesSync() {
      const entry = mockFs.files.get(this.uri);
      if (!entry) throw new Error('missing');
      return entry.bytes;
    }
    delete() {
      mockFs.files.delete(this.uri);
    }
  }
  class Directory {
    uri: string;
    constructor(parent: { uri: string } | string, name?: string) {
      this.uri = name === undefined ? (parent as string) : join(parent, name);
    }
    get exists() {
      return mockFs.dirs.has(this.uri);
    }
    create() {
      mockFs.dirs.add(this.uri);
    }
    list() {
      return Array.from(mockFs.files.keys())
        .filter((uri) => uri.slice(0, uri.lastIndexOf('/')) === this.uri)
        .map((uri) => new File(this, uri.slice(uri.lastIndexOf('/') + 1)));
    }
  }
  return { File, Directory, Paths: { get cache() { return new Directory('file:///cache'); } } };
});

const PDF_BYTES = new Uint8Array(Array.from('%PDF-1.7\n%synthetic\n%%EOF\n', (c) => c.charCodeAt(0)));
const pdf: CheckedFile = { bytes: PDF_BYTES as Uint8Array<ArrayBuffer>, mimeType: 'application/pdf', fileName: 'report.pdf', kind: 'pdf' };
const FOLDER = 'file:///cache/medifamily-pdf-open';

function load(): typeof import('./pdfOpenWith') {
  let mod!: typeof import('./pdfOpenWith');
  jest.isolateModules(() => {
    mod = jest.requireActual<typeof import('./pdfOpenWith')>('./pdfOpenWith');
  });
  return mod;
}

beforeEach(() => {
  mockFs.files.clear();
  mockFs.dirs = new Set(['file:///cache']);
  mockSharing.isAvailableAsync.mockClear();
  mockSharing.shareAsync.mockClear();
  mockUuid = 0;
});

describe('pdfOpenWith (Android and iOS wiring)', () => {
  it('writes the copy into the app cache folder and opens the system sheet for a PDF', async () => {
    const { pdfOpener } = load();
    await expect(pdfOpener!.isAvailable()).resolves.toBe(true);
    expect(mockSharing.isAvailableAsync).toHaveBeenCalledTimes(1);

    await expect(pdfOpener!.open(pdf, () => true)).resolves.toBe('offered');
    const uri = `${FOLDER}/medifamily-00000000-0000-4000-8000-000000000001.pdf`;
    expect(Array.from(mockFs.files.get(uri)!.bytes)).toEqual(Array.from(PDF_BYTES));
    expect(mockSharing.shareAsync).toHaveBeenCalledWith(uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: 'Open PDF with…' });
    expect(uri.startsWith('file:///cache/')).toBe(true); // private cache, never shared storage
  });

  it('reports a share failure and removes the copy', async () => {
    mockSharing.shareAsync.mockImplementationOnce(() => Promise.reject(new Error('no app')));
    const { pdfOpener } = load();
    await expect(pdfOpener!.open(pdf, () => true)).rejects.toMatchObject({ code: 'unknown' });
    expect(mockFs.files.size).toBe(0);
  });

  it('cleans stale copies at start-up and every copy on sign-out or a change of account', () => {
    const old = Date.now() - 60 * 60 * 1000;
    mockFs.dirs.add(FOLDER);
    mockFs.files.set(`${FOLDER}/medifamily-aaaaaaaa-0000-4000-8000-000000000000.pdf`, { bytes: PDF_BYTES, modificationTime: old });
    mockFs.files.set(`${FOLDER}/medifamily-bbbbbbbb-0000-4000-8000-000000000000.pdf`, { bytes: PDF_BYTES, modificationTime: Date.now() });

    const { startPdfCopyMaintenance } = load();
    let notify!: (account: { id: string } | null) => void;
    const subscribe = jest.fn((listener: (account: { id: string } | null) => void) => {
      notify = listener;
      return () => {};
    });
    startPdfCopyMaintenance(subscribe);
    startPdfCopyMaintenance(subscribe); // once per app start
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(Array.from(mockFs.files.keys())).toEqual([`${FOLDER}/medifamily-bbbbbbbb-0000-4000-8000-000000000000.pdf`]);

    notify({ id: 'account-1' });
    notify({ id: 'account-1' }); // same account again: the fresh copy stays
    expect(mockFs.files.size).toBe(1);

    notify({ id: 'account-2' }); // another account: everything goes
    expect(mockFs.files.size).toBe(0);

    mockFs.files.set(`${FOLDER}/medifamily-cccccccc-0000-4000-8000-000000000000.pdf`, { bytes: PDF_BYTES, modificationTime: Date.now() });
    notify(null); // signed out
    expect(mockFs.files.size).toBe(0);
  });
});

describe('pdfOpenWith.web', () => {
  it('has no "Open with" step and nothing to clean on web', () => {
    expect(web.pdfOpener).toBeNull();
    const subscribe = jest.fn(() => () => {});
    web.startPdfCopyMaintenance(subscribe);
    expect(subscribe).not.toHaveBeenCalled();
  });
});
