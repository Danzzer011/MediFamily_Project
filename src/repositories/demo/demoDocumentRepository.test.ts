import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { SUPPORTED_FILE_TYPES, type MedicalDocument, type PickedFile } from '../../models/MedicalDocument';
import type { Prescription } from '../../models/Prescription';
import type { DocumentDetails } from '../documentRepository';
import { demoTables, setDemoCurrentAccount } from './demoDatabase';
import { demoDocumentRepository as repository } from './demoDocumentRepository';

// Only the pretend network delay is skipped; every repository rule runs for real.
jest.mock('./demoDatabase', () => ({
  ...jest.requireActual<typeof import('./demoDatabase')>('./demoDatabase'),
  demoRequest: () => Promise.resolve(),
}));

const PROFILE = 'demo-profile-father'; // created by the demo account Daniel
const OTHER_PROFILE = 'demo-profile-grandmother'; // created by Mazen; Daniel only has a pending invitation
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

describe('demoDocumentRepository get', () => {
  it('returns an existing document of the profile', async () => {
    const created = await repository.create(PROFILE, details, file);
    expect(await repository.get(PROFILE, created.id)).toEqual(created);
  });

  it('returns a copy, so changing it does not change the saved document', async () => {
    const created = await repository.create(PROFILE, details, file);
    const copy = await repository.get(PROFILE, created.id);
    if (copy) copy.title = 'Changed outside';
    expect((await repository.get(PROFILE, created.id))?.title).toBe('Test scan');
  });

  it('returns null for a missing or deleted document', async () => {
    expect(await repository.get(PROFILE, 'no-such-document')).toBeNull();
    const created = await repository.create(PROFILE, details, file);
    await repository.remove(PROFILE, created.id, 1);
    expect(await repository.get(PROFILE, created.id)).toBeNull();
  });

  it('returns null, without an error, for a profile the caller cannot access', async () => {
    setDemoCurrentAccount('demo-account-mazen'); // creator of the grandmother profile, no access to the father profile
    await expect(repository.create(PROFILE, details, file)).rejects.toMatchObject({ code: 'not_allowed' });
    const grandmotherDoc = await repository.create(OTHER_PROFILE, details, file);
    setDemoCurrentAccount('demo-account-daniel'); // only a pending invitee of the grandmother profile
    await expect(repository.get(OTHER_PROFILE, grandmotherDoc.id)).resolves.toBeNull();
    await expect(repository.get('no-such-profile', grandmotherDoc.id)).resolves.toBeNull();
  });

  it('does not return a document of another profile through a profile the caller can open', async () => {
    setDemoCurrentAccount('demo-account-mazen');
    const grandmotherDoc = await repository.create(OTHER_PROFILE, details, file);
    setDemoCurrentAccount('demo-account-daniel');
    // Daniel can open the father profile, but this document belongs to the grandmother profile
    await expect(repository.get(PROFILE, grandmotherDoc.id)).resolves.toBeNull();
  });

  it('lets an accepted member open the document', async () => {
    const created = await repository.create(PROFILE, details, file);
    setDemoCurrentAccount('demo-account-mohab'); // accepted member of the father profile
    expect(await repository.get(PROFILE, created.id)).toEqual(created);
  });
});

describe('demoDocumentRepository delete and prescription links', () => {
  let counter = 0;

  // A prescription of the father profile that links the document, added straight to the demo
  // table as a test fixture (the prescription module itself is not used or changed here).
  function linkedPrescription(documentId: string | null): Prescription {
    counter += 1;
    const prescription: Prescription = {
      id: `test-prescription-${counter}`,
      version: 3,
      createdAt: '2026-11-01T08:00:00.000Z',
      updatedAt: '2026-11-01T08:00:00.000Z',
      profileId: PROFILE,
      doctorName: 'Dr. Test',
      speciality: 'Cardiology',
      visitDate: '2026-11-01',
      medicines: [
        { id: `test-medicine-${counter}`, medicineName: 'Metformin 500 mg', dosageInstructions: 'Twice daily', medicationId: 'demo-medication-metformin', position: 0 },
      ],
      attachmentDocumentId: documentId,
    };
    demoTables.prescriptions.push(prescription);
    return prescription;
  }

  function snapshot<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
  }

  it('clears every link to the deleted document and gives those prescriptions a new version', async () => {
    const created = await repository.create(PROFILE, details, file);
    const first = linkedPrescription(created.id);
    const second = linkedPrescription(created.id);
    const before = snapshot([first, second]);
    jest.setSystemTime(new Date('2026-12-01T11:00:00.000Z'));

    await repository.remove(PROFILE, created.id, 1);

    const pairs: [Prescription, Prescription][] = [[first, before[0]], [second, before[1]]];
    for (const [now, was] of pairs) {
      expect(now.attachmentDocumentId).toBeNull();
      expect(now.version).toBe(was.version + 1);
      expect(now.updatedAt).toBe('2026-12-01T11:00:00.000Z');
      // the written prescription is unchanged apart from the link, version and timestamp
      expect({ ...now, attachmentDocumentId: was.attachmentDocumentId, version: was.version, updatedAt: was.updatedAt }).toEqual(was);
    }
  });

  it('keeps prescribed medicines and medication schedules unchanged', async () => {
    const created = await repository.create(PROFILE, details, file);
    const prescription = linkedPrescription(created.id);
    const medicinesBefore = snapshot(prescription.medicines);
    const medicationsBefore = snapshot(demoTables.medications);

    await repository.remove(PROFILE, created.id, 1);

    expect(prescription.medicines).toEqual(medicinesBefore);
    expect(demoTables.medications).toEqual(medicationsBefore);
  });

  it('does not touch prescriptions that link another document or none', async () => {
    const deleted = await repository.create(PROFILE, details, file);
    const kept = await repository.create(PROFILE, details, file);
    const otherLink = linkedPrescription(kept.id);
    const noLink = linkedPrescription(null);
    const before = snapshot([otherLink, noLink]);

    await repository.remove(PROFILE, deleted.id, 1);

    expect([otherLink, noLink]).toEqual(before);
  });

  it('changes nothing when the delete is stale', async () => {
    const created = await repository.create(PROFILE, details, file);
    const prescription = linkedPrescription(created.id);
    const current = await repository.updateDetails(PROFILE, created.id, 1, changed); // someone else edited it
    const before = snapshot(prescription);

    await expect(repository.remove(PROFILE, created.id, 1)).rejects.toMatchObject({ code: 'stale_record' });

    expect(prescription).toEqual(before); // link, version and timestamp unchanged
    expect(await repository.get(PROFILE, created.id)).toEqual(current);
  });

  it('changes nothing when the delete is refused for lack of access', async () => {
    const created = await repository.create(PROFILE, details, file);
    const prescription = linkedPrescription(created.id);
    const before = snapshot(prescription);
    setDemoCurrentAccount('demo-account-mazen');

    await expect(repository.remove(PROFILE, created.id, 1)).rejects.toMatchObject({ code: 'not_allowed' });

    setDemoCurrentAccount('demo-account-daniel');
    expect(prescription).toEqual(before);
    expect(await repository.get(PROFILE, created.id)).toEqual(created);
  });
});

describe('demoDocumentRepository downloadFile', () => {
  it('says that a sample document has no stored file', async () => {
    await expect(repository.downloadFile(PROFILE, 'demo-document-1')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('does not return a document of a profile without access', async () => {
    await expect(repository.downloadFile(OTHER_PROFILE, 'demo-document-1')).rejects.toBeDefined();
  });

  it('returns the bytes of a file added in the demo', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({ arrayBuffer: async () => bytes.buffer })) as unknown as typeof fetch;
    try {
      const created = await repository.create(PROFILE, details, file);
      const result = await repository.downloadFile(PROFILE, created.id);
      expect(new Uint8Array(result.bytes)).toEqual(bytes);
      expect(result).toMatchObject({ mimeType: 'image/jpeg', fileName: 'scan.jpg' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
