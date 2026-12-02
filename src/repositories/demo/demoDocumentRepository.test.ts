import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { SUPPORTED_FILE_TYPES, type MedicalDocument, type PickedFile } from '../../models/MedicalDocument';
import type { DocumentDetails } from '../documentRepository';
import { setDemoCurrentAccount } from './demoDatabase';
import { demoDocumentRepository as repository } from './demoDocumentRepository';

// Only the pretend network delay is skipped; every repository rule runs for real.
jest.mock('./demoDatabase', () => ({
  ...jest.requireActual<typeof import('./demoDatabase')>('./demoDatabase'),
  demoRequest: () => Promise.resolve(),
}));

const PROFILE = 'demo-profile-father'; // created by the demo account Daniel
const file: PickedFile = { uri: 'file:///test/scan.jpg', fileName: 'scan.jpg', mimeType: 'image/jpeg' };
const details: DocumentDetails = { title: 'Test scan', category: 'scan', relevantDate: '2026-11-30' };
const changed: DocumentDetails = { title: 'Renamed scan', category: 'lab_report', relevantDate: '2026-11-29' };

async function find(id: string): Promise<MedicalDocument | undefined> {
  return (await repository.list(PROFILE)).find((d) => d.id === id);
}

beforeAll(() => {
  // only Date is faked, so updatedAt can be checked; promises and timers stay real
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});
afterAll(() => {
  jest.useRealTimers();
});
beforeEach(() => {
  jest.setSystemTime(new Date('2026-12-01T09:00:00.000Z'));
  setDemoCurrentAccount('demo-account-daniel');
});

describe('demoDocumentRepository versioning', () => {
  it('creates new documents at version 1', async () => {
    const created = await repository.create(PROFILE, details, file);
    expect(created.version).toBe(1);
    expect(created.updatedAt).toBe(created.createdAt);
  });

  it('updates details with the current version, adds 1 to it and refreshes updatedAt', async () => {
    const created = await repository.create(PROFILE, details, file);
    jest.setSystemTime(new Date('2026-12-01T10:00:00.000Z'));
    const updated = await repository.updateDetails(PROFILE, created.id, 1, changed);
    expect(updated).toMatchObject({ ...changed, version: 2 });
    expect(updated.updatedAt).toBe('2026-12-01T10:00:00.000Z');
    expect(updated.createdAt).toBe(created.createdAt);
    // the file itself never changes
    expect(updated).toMatchObject({ storagePath: created.storagePath, originalFileName: 'scan.jpg', mimeType: 'image/jpeg' });
    expect(await find(created.id)).toEqual(updated);
  });

  it('keeps counting up on every successful update', async () => {
    const created = await repository.create(PROFILE, details, file);
    await repository.updateDetails(PROFILE, created.id, 1, changed);
    const third = await repository.updateDetails(PROFILE, created.id, 2, details);
    expect(third.version).toBe(3);
  });

  it('refuses an update with an outdated version and changes nothing', async () => {
    const created = await repository.create(PROFILE, details, file);
    const current = await repository.updateDetails(PROFILE, created.id, 1, changed); // someone else saved first
    await expect(repository.updateDetails(PROFILE, created.id, 1, details)).rejects.toMatchObject({ code: 'stale_record' });
    expect(await find(created.id)).toEqual(current);
  });

  it('deletes with the current version', async () => {
    const created = await repository.create(PROFILE, details, file);
    await repository.remove(PROFILE, created.id, 1);
    expect(await find(created.id)).toBeUndefined();
  });

  it('refuses a delete with an outdated version and keeps the document', async () => {
    const created = await repository.create(PROFILE, details, file);
    const current = await repository.updateDetails(PROFILE, created.id, 1, changed);
    await expect(repository.remove(PROFILE, created.id, 1)).rejects.toMatchObject({ code: 'stale_record' });
    expect(await find(created.id)).toEqual(current);
  });

  it.each([0, -1, 1.5, Number.NaN, 2])('refuses version %p and changes nothing', async (badVersion) => {
    const created = await repository.create(PROFILE, details, file);
    await expect(repository.updateDetails(PROFILE, created.id, badVersion, changed)).rejects.toMatchObject({ code: 'stale_record' });
    await expect(repository.remove(PROFILE, created.id, badVersion)).rejects.toMatchObject({ code: 'stale_record' });
    expect(await find(created.id)).toEqual(created);
  });

  it('reports a document deleted by someone else as stale', async () => {
    const created = await repository.create(PROFILE, details, file);
    await repository.remove(PROFILE, created.id, 1);
    await expect(repository.updateDetails(PROFILE, created.id, 1, changed)).rejects.toMatchObject({ code: 'stale_record' });
    await expect(repository.remove(PROFILE, created.id, 1)).rejects.toMatchObject({ code: 'stale_record' });
  });

  it('still checks access before the version', async () => {
    const created = await repository.create(PROFILE, details, file);
    setDemoCurrentAccount('demo-account-mazen'); // no access to this profile
    await expect(repository.updateDetails(PROFILE, created.id, 1, changed)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(repository.remove(PROFILE, created.id, 1)).rejects.toMatchObject({ code: 'not_allowed' });
    setDemoCurrentAccount('demo-account-daniel');
    expect(await find(created.id)).toEqual(created);
  });

  it('still refuses unsupported file types when adding', async () => {
    await expect(repository.create(PROFILE, details, { ...file, mimeType: 'text/plain' })).rejects.toMatchObject({ code: 'validation' });
  });
});

describe('demoDocumentRepository supported file types', () => {
  it.each([...SUPPORTED_FILE_TYPES])('saves a %s file', async (mimeType) => {
    const created = await repository.create(PROFILE, details, { ...file, mimeType });
    expect(created.mimeType).toBe(mimeType);
    expect(await find(created.id)).toEqual(created);
  });

  it('stores the type written the standard way', async () => {
    const created = await repository.create(PROFILE, details, { ...file, mimeType: 'IMAGE/PNG' });
    expect(created.mimeType).toBe('image/png');
  });

  it('saves an image/jpg file as image/jpeg', async () => {
    const created = await repository.create(PROFILE, details, { ...file, mimeType: 'image/jpg' });
    expect(created.mimeType).toBe('image/jpeg');
  });

  it.each(['image/gif', 'image/heif', 'text/plain', 'application/zip', '', undefined])('creates nothing for type %p', async (mimeType) => {
    const before = await repository.list(PROFILE);
    const picked = { ...file, mimeType } as PickedFile;
    await expect(repository.create(PROFILE, details, picked)).rejects.toMatchObject({ code: 'validation' });
    expect(await repository.list(PROFILE)).toEqual(before);
  });

  it('creates nothing for a missing or broken file', async () => {
    const before = await repository.list(PROFILE);
    await expect(repository.create(PROFILE, details, null as unknown as PickedFile)).rejects.toMatchObject({ code: 'validation' });
    await expect(repository.create(PROFILE, details, { ...file, uri: '' })).rejects.toMatchObject({ code: 'validation' });
    expect(await repository.list(PROFILE)).toEqual(before);
  });
});
