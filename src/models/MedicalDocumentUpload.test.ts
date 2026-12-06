import { describe, expect, it } from '@jest/globals';

import {
  buildStoragePath,
  EMPTY_FILE_MESSAGE,
  FILE_TOO_LARGE_MESSAGE,
  MAX_DOCUMENT_BYTES,
  originalFileNameFor,
  storageFileName,
  validateFileSize,
} from './MedicalDocument';

const PROFILE = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const UPLOAD = '11111111-2222-4333-8444-555555555555';
// the storage policy's rules for the last part of the path
const STORAGE_NAME = /^[A-Za-z0-9._-]{1,255}$/;

describe('validateFileSize', () => {
  it('uses the bucket limit of 10 MiB', () => {
    expect(MAX_DOCUMENT_BYTES).toBe(10485760);
  });

  it.each([1, 1024, 10485760])('accepts %i bytes', (size) => {
    expect(validateFileSize(size)).toBeNull();
  });

  it('rejects one byte over the limit', () => {
    expect(validateFileSize(10485761)).toBe(FILE_TOO_LARGE_MESSAGE);
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects an empty or invalid size: %p', (size) => {
    expect(validateFileSize(size)).toBe(EMPTY_FILE_MESSAGE);
  });
});

describe('storageFileName', () => {
  it.each([
    ['scan.jpg', 'image/jpeg', 'scan.jpg'],
    ['IMG 2041.JPG', 'image/jpg', 'IMG_2041.jpg'],
    ['report.final.pdf', 'application/pdf', 'report.final.pdf'],
    ['تحليل دم.pdf', 'application/pdf', 'document.pdf'],
    ['../../etc/passwd', 'image/png', 'passwd.png'],
    [String.raw`C:\Users\x\photo.heic`, 'image/heic', 'photo.heic'],
    ['...', 'image/webp', 'document.webp'],
    ['photo.png', 'image/jpeg', 'photo.jpg'],
  ])('%s (%s) -> %s', (name, type, expected) => {
    expect(storageFileName(name, type)).toBe(expected);
  });

  it('keeps names short and valid for the storage policy', () => {
    const name = storageFileName(`${'a'.repeat(300)}.pdf`, 'application/pdf');
    expect(name.length).toBeLessThanOrEqual(100);
    expect(name).toMatch(STORAGE_NAME);
    expect(name.endsWith('.pdf')).toBe(true);
  });
});

describe('buildStoragePath', () => {
  it('builds {profile}/{upload}/{name}', () => {
    expect(buildStoragePath(PROFILE, UPLOAD, 'My scan.png', 'image/png')).toBe(`${PROFILE}/${UPLOAD}/My_scan.png`);
  });

  it('refuses an id that is not a lowercase uuid, or a bad upload id', () => {
    expect(() => buildStoragePath('demo-profile-father', UPLOAD, 'a.png', 'image/png')).toThrow();
    expect(() => buildStoragePath(PROFILE.toUpperCase(), UPLOAD, 'a.png', 'image/png')).toThrow();
    expect(() => buildStoragePath(PROFILE, 'short', 'a.png', 'image/png')).toThrow();
    expect(() => buildStoragePath(PROFILE, 'has/slash-1234', 'a.png', 'image/png')).toThrow();
  });
});

describe('originalFileNameFor', () => {
  it('keeps the original name, trimmed and at most 255 characters', () => {
    expect(originalFileNameFor('  تحليل دم.pdf ')).toBe('تحليل دم.pdf');
    expect(originalFileNameFor('   ')).toBe('document');
    expect(originalFileNameFor('x'.repeat(400))).toHaveLength(255);
  });
});
