import { describe, expect, it } from '@jest/globals';

import { isSupportedFileType, normalisePickedFile, SUPPORTED_FILE_TYPES, UNSUPPORTED_FILE_MESSAGE, validatePickedFile } from './MedicalDocument';

const file = { uri: 'file:///test/scan', fileName: 'scan' };

describe('SUPPORTED_FILE_TYPES', () => {
  it('lists exactly the five types of the database contract', () => {
    expect([...SUPPORTED_FILE_TYPES]).toEqual(['image/jpeg', 'image/png', 'image/heic', 'image/webp', 'application/pdf']);
  });
});

describe('validatePickedFile', () => {
  it.each([...SUPPORTED_FILE_TYPES])('accepts %s', (mimeType) => {
    expect(validatePickedFile({ ...file, mimeType })).toBeNull();
    expect(isSupportedFileType(mimeType)).toBe(true);
  });

  it('ignores letter case and spaces around the type', () => {
    expect(validatePickedFile({ ...file, mimeType: ' IMAGE/JPEG ' })).toBeNull();
    expect(normalisePickedFile({ ...file, mimeType: ' Application/PDF ' }).mimeType).toBe('application/pdf');
  });

  it('accepts the non-standard image/jpg and stores it as image/jpeg', () => {
    expect(validatePickedFile({ ...file, mimeType: 'image/jpg' })).toBeNull();
    expect(validatePickedFile({ ...file, mimeType: ' IMAGE/JPG ' })).toBeNull();
    expect(isSupportedFileType('image/jpg')).toBe(true);
    expect(normalisePickedFile({ ...file, mimeType: 'image/jpg' }).mimeType).toBe('image/jpeg');
    // the canonical list itself is unchanged
    expect(SUPPORTED_FILE_TYPES).not.toContain('image/jpg');
  });

  it('keeps image/heif unsupported', () => {
    expect(validatePickedFile({ ...file, mimeType: 'image/heif' })).toBe(UNSUPPORTED_FILE_MESSAGE);
    expect(isSupportedFileType('image/heif')).toBe(false);
  });

  it.each(['image/gif', 'image/bmp', 'image/svg+xml', 'image/heif', 'image/jpeg2000', 'text/plain', 'application/zip', 'video/mp4', 'image/', 'image/*'])(
    'rejects unsupported type %s',
    (mimeType) => {
      expect(validatePickedFile({ ...file, mimeType })).toBe(UNSUPPORTED_FILE_MESSAGE);
    },
  );

  it.each([undefined, null, '', '   ', 42])('rejects a missing or invalid type: %p', (mimeType) => {
    expect(validatePickedFile({ ...file, mimeType })).toBe(UNSUPPORTED_FILE_MESSAGE);
  });

  it.each([null, undefined, 'file.pdf', 7])('rejects a missing file: %p', (bad) => {
    expect(validatePickedFile(bad)).toBe('Take a photo or choose a file.');
  });

  it('rejects a file without an address or a name', () => {
    expect(validatePickedFile({ ...file, uri: '', mimeType: 'image/png' })).not.toBeNull();
    expect(validatePickedFile({ ...file, fileName: ' ', mimeType: 'image/png' })).not.toBeNull();
    expect(validatePickedFile({ fileName: 'scan.png', mimeType: 'image/png' })).not.toBeNull();
  });
});
