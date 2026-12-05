import { describe, expect, it } from '@jest/globals';

import {
  contentDisposition,
  corsHeaders,
  DOWNLOADABLE_TYPES,
  isDocumentId,
  noStoreHeaders,
  safeContentType,
  safeFileName,
  statusFor,
} from './documentResponse';

describe('isDocumentId', () => {
  it('accepts a uuid only', () => {
    expect(isDocumentId('3f6b2c1e-8a4d-4f2b-9c1a-2d7e5b8f0a11')).toBe(true);
    for (const bad of ['', 'abc', '3f6b2c1e-8a4d-4f2b-9c1a', '../etc/passwd', 'P/abcdefgh/scan.jpg', 42, null, undefined]) {
      expect(isDocumentId(bad)).toBe(false);
    }
  });
});

describe('safeContentType', () => {
  it.each([...DOWNLOADABLE_TYPES])('passes through the canonical type %s', (type) => {
    expect(safeContentType(type)).toBe(type);
  });

  it('normalises case and spaces of an allowed type', () => {
    expect(safeContentType(' Application/PDF ')).toBe('application/pdf');
  });

  it.each(['text/html', 'image/svg+xml', 'application/javascript', 'image/heif', '', 'text/html; charset=utf-8', null, 7])(
    'turns the untrusted value %p into application/octet-stream',
    (type) => {
      expect(safeContentType(type)).toBe('application/octet-stream');
    },
  );
});

describe('safeFileName', () => {
  it('keeps a normal name and matches the extension to the safe type', () => {
    expect(safeFileName('blood-test.pdf', 'application/pdf')).toBe('blood-test.pdf');
    expect(safeFileName('scan.png', 'image/jpeg')).toBe('scan.jpg');
    expect(safeFileName('photo', 'image/webp')).toBe('photo.webp');
  });

  it('removes path parts, control characters, quotes, backslashes and semicolons', () => {
    expect(safeFileName('../../etc/passwd', 'application/pdf')).toBe('passwd.pdf');
    expect(safeFileName('C:\\Users\\x\\a"b;c\r\nSet-Cookie: x.pdf', 'application/pdf')).toBe('abcSet-Cookie: x.pdf');
  });

  it('never returns an empty or hidden-file name', () => {
    expect(safeFileName('', 'application/pdf')).toBe('document.pdf');
    expect(safeFileName('...', 'image/png')).toBe('document.png');
    expect(safeFileName(null, 'application/octet-stream')).toBe('document');
  });

  it('limits the length to 150 characters and keeps the extension', () => {
    const name = safeFileName('a'.repeat(400) + '.pdf', 'application/pdf');
    expect(name.length).toBe(150);
    expect(name.endsWith('.pdf')).toBe(true);
  });
});

describe('contentDisposition', () => {
  it('is an attachment with an ASCII fallback and an encoded UTF-8 name', () => {
    expect(contentDisposition('report.pdf')).toBe(`attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`);
    const header = contentDisposition('تحليل دم.pdf');
    expect(header.startsWith('attachment; filename="')).toBe(true);
    expect(header).toContain("filename*=UTF-8''%D8%AA");
    expect(/[^\x20-\x7e]/.test(header)).toBe(false); // the header itself stays ASCII
  });
});

describe('response headers', () => {
  it('forbid caching, sniffing and rendering', () => {
    const headers = noStoreHeaders();
    expect(headers['Cache-Control']).toBe('private, no-store, max-age=0');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Content-Security-Policy']).toContain('sandbox');
    expect(headers.Vary).toBe('Authorization');
  });

  it('allow only POST and OPTIONS cross-origin, without credentials', () => {
    const headers = corsHeaders();
    expect(headers['Access-Control-Allow-Methods']).toBe('POST, OPTIONS');
    expect(headers['Access-Control-Allow-Credentials']).toBeUndefined();
  });

  it('map every error to the agreed status', () => {
    expect([statusFor('validation'), statusFor('auth'), statusFor('not_found'), statusFor('method_not_allowed'), statusFor('unknown')]).toEqual([400, 401, 404, 405, 500]);
  });
});
