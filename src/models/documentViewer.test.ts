import { describe, expect, it } from '@jest/globals';

import {
  DAMAGED_FILE_MESSAGE,
  HEIC_NOT_SHOWN_MESSAGE,
  IMAGE_NOT_SHOWN_MESSAGE,
  INCOMPLETE_FILE_MESSAGE,
  VIEW_UNSUPPORTED_MESSAGE,
  bytesToBase64,
  checkDownloadedFile,
  detectFileType,
  imageNotShownMessage,
} from './documentViewer';
import { AppError } from './errors';
import { MAX_DOCUMENT_BYTES } from './MedicalDocument';

// Synthetic file headers only; no real documents.
const bytesOf = (...parts: (string | number[])[]): ArrayBuffer => {
  const out: number[] = [];
  for (const part of parts) {
    if (typeof part === 'string') for (const ch of part) out.push(ch.charCodeAt(0));
    else out.push(...part);
  }
  return new Uint8Array(out).buffer;
};
const PNG = bytesOf('\x89PNG\r\n\x1a\n', [0, 0, 0, 13]);
const JPEG = bytesOf([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const PDF = bytesOf('%PDF-1.4\n%synthetic\n');
const WEBP = bytesOf('RIFF', [4, 0, 0, 0], 'WEBPVP8 ');
const HEIC = bytesOf([0, 0, 0, 24], 'ftypheic', [0, 0, 0, 0]);
const GIF = bytesOf('GIF89a', [1, 0, 1, 0]);

function thrown(fn: () => unknown): AppError {
  try {
    fn();
  } catch (error) {
    return error as AppError;
  }
  throw new Error('expected an error');
}

describe('detectFileType', () => {
  it('recognises every approved type from its first bytes', () => {
    expect(detectFileType(new Uint8Array(PNG))).toBe('image/png');
    expect(detectFileType(new Uint8Array(JPEG))).toBe('image/jpeg');
    expect(detectFileType(new Uint8Array(PDF))).toBe('application/pdf');
    expect(detectFileType(new Uint8Array(WEBP))).toBe('image/webp');
    expect(detectFileType(new Uint8Array(HEIC))).toBe('image/heic');
  });

  it('returns null for other or too-short data', () => {
    expect(detectFileType(new Uint8Array(GIF))).toBeNull();
    expect(detectFileType(new Uint8Array([0xff, 0xd8]))).toBeNull();
    expect(detectFileType(new Uint8Array(0))).toBeNull();
  });
});

describe('checkDownloadedFile', () => {
  it('accepts a PNG image and a PDF that match their saved type', () => {
    expect(checkDownloadedFile({ bytes: PNG, mimeType: 'image/png', fileName: 'scan.png' }, 'image/png')).toMatchObject({
      kind: 'image',
      mimeType: 'image/png',
      fileName: 'scan.png',
    });
    const pdf = checkDownloadedFile({ bytes: PDF, mimeType: 'application/pdf', fileName: 'report.pdf' }, 'application/pdf');
    expect(pdf.kind).toBe('pdf');
    expect(Array.from(pdf.bytes)).toEqual(Array.from(new Uint8Array(PDF))); // bytes unchanged
  });

  it('accepts the image/jpg alias and upper-case types', () => {
    expect(checkDownloadedFile({ bytes: JPEG, mimeType: 'IMAGE/JPG', fileName: 'a.jpg' }, 'image/jpeg').mimeType).toBe('image/jpeg');
  });

  it('rejects an empty, missing or non-binary response as incomplete', () => {
    for (const file of [null, undefined, { bytes: new ArrayBuffer(0), mimeType: 'image/png', fileName: 'x' }, { bytes: 'text' as unknown as ArrayBuffer, mimeType: 'image/png', fileName: 'x' }]) {
      const error = thrown(() => checkDownloadedFile(file, 'image/png'));
      expect(error).toMatchObject({ code: 'unknown', message: INCOMPLETE_FILE_MESSAGE });
    }
  });

  it('rejects a response larger than the 10 MiB limit', () => {
    const big = new Uint8Array(MAX_DOCUMENT_BYTES + 1);
    big.set(new Uint8Array(PDF));
    expect(thrown(() => checkDownloadedFile({ bytes: big.buffer, mimeType: 'application/pdf', fileName: 'x.pdf' }, 'application/pdf'))).toMatchObject({
      message: DAMAGED_FILE_MESSAGE,
    });
  });

  it('rejects an unsupported MIME type such as GIF', () => {
    expect(thrown(() => checkDownloadedFile({ bytes: GIF, mimeType: 'image/gif', fileName: 'x.gif' }, 'image/gif'))).toMatchObject({
      code: 'validation',
      message: VIEW_UNSUPPORTED_MESSAGE,
    });
  });

  it('rejects a type different from the one saved for the document', () => {
    expect(thrown(() => checkDownloadedFile({ bytes: PDF, mimeType: 'application/pdf', fileName: 'x' }, 'image/png')).message).toBe(DAMAGED_FILE_MESSAGE);
  });

  it('rejects bytes that are not really the stated type (damaged or wrong file)', () => {
    expect(thrown(() => checkDownloadedFile({ bytes: bytesOf('<html>error</html>'), mimeType: 'image/png', fileName: 'x' }, 'image/png'))).toMatchObject({
      code: 'unknown',
      message: DAMAGED_FILE_MESSAGE,
    });
    // a cut-off PNG header
    expect(thrown(() => checkDownloadedFile({ bytes: PNG.slice(0, 4), mimeType: 'image/png', fileName: 'x' }, 'image/png')).message).toBe(DAMAGED_FILE_MESSAGE);
  });
});

describe('imageNotShownMessage', () => {
  it('is honest about HEIC support and generic for other images', () => {
    expect(imageNotShownMessage('image/heic')).toBe(HEIC_NOT_SHOWN_MESSAGE);
    expect(imageNotShownMessage('image/png')).toBe(IMAGE_NOT_SHOWN_MESSAGE);
  });
});

describe('bytesToBase64', () => {
  it('matches the standard encoding for every padding case and for long input', () => {
    const samples = [new Uint8Array([]), new Uint8Array([1]), new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]), new Uint8Array(new Uint8Array(PNG))];
    const long = new Uint8Array(20000).map((_, i) => (i * 7) % 256);
    for (const sample of [...samples, long]) {
      expect(bytesToBase64(sample)).toBe(Buffer.from(sample).toString('base64'));
    }
  });
});
