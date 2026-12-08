import { beforeEach, describe, expect, it } from '@jest/globals';

import {
  codeFromRpcError,
  type DeleteRequest,
  type DeletionDependencies,
  isPathOfProfile,
  parseDeleteRequest,
  RpcError,
  runDocumentDeletion,
  statusFor,
} from './deletionFlow';

// The delete-document steps, run against an in-memory MODEL of the database contract in
// supabase/migrations/20261206000100_medical_documents_deletion.sql (begin/finish rules, access
// rule, version rule, prescription FK "set null" + version trigger) and of the bucket.
// The SQL itself is checked statically in supabase/tests/documentDeletionMigration.test.ts and
// against the real project by supabase/tests/run-document-deletion-tests.mjs (after deployment).
// Synthetic ids only.

const P = '11111111-1111-4111-8111-111111111111'; // profile P: creator A, member B
const Q = '22222222-2222-4222-8222-222222222222'; // profile Q: creator D only
const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const C = 'cccccccc-0000-4000-8000-00000000000c'; // pending invitee of P (not a member)
const D = 'dddddddd-0000-4000-8000-00000000000d'; // outsider of P
const DOC = '33333333-3333-4333-8333-333333333333';
const OTHER_DOC = '44444444-4444-4444-8444-444444444444';
const Q_DOC = '55555555-5555-4555-8555-555555555555';

type Doc = { id: string; profileId: string; version: number; storagePath: string; deletionPending: boolean };
type Prescription = { id: string; profileId: string; version: number; attachmentDocumentId: string | null; medicines: string[] };

let profiles: Map<string, { creator: string; members: Set<string>; deletionPending: boolean }>;
let documents: Map<string, Doc>;
let objects: Set<string>;
let prescriptions: Prescription[];
let storageFails: number;
let finishFails: number;
let removed: string[];

const path = (profile: string, upload: string, name: string) => `${profile}/${upload}/${name}`;

// --- model of begin_document_deletion (same order of checks as the SQL) ---
async function begin(actor: string, req: DeleteRequest) {
  if (!actor) throw new RpcError('not_allowed');
  if (req.expectedVersion < 1) throw new RpcError('validation:A valid record version is required.');
  const found = documents.get(req.documentId);
  if (!found || found.profileId !== req.profileId) throw new RpcError('not_found');
  const profile = profiles.get(found.profileId);
  if (!profile || profile.deletionPending || !(profile.creator === actor || profile.members.has(actor))) throw new RpcError('not_found');
  if (found.deletionPending) {
    if (found.version - 1 !== req.expectedVersion) throw new RpcError('stale_record');
    return { storagePath: found.storagePath, resumed: true };
  }
  if (found.version !== req.expectedVersion) throw new RpcError('stale_record');
  found.deletionPending = true;
  found.version += 1; // tg_bump_version
  return { storagePath: found.storagePath, resumed: false };
}

// --- model of finish_document_deletion ---
async function finish(documentId: string): Promise<'deleted' | 'already_deleted'> {
  if (finishFails > 0) {
    finishFails--;
    throw new Error('connection reset');
  }
  const found = documents.get(documentId);
  if (!found) return 'already_deleted';
  if (!found.deletionPending) throw new RpcError('not_allowed');
  if (objects.has(found.storagePath)) throw new RpcError('storage_object_present');
  documents.delete(documentId);
  for (const rx of prescriptions) {
    if (rx.attachmentDocumentId === documentId) {
      rx.attachmentDocumentId = null; // FK on delete set null (attachment_document_id)
      rx.version += 1; // shared tg_bump_version fires for the referential update
    }
  }
  return 'deleted';
}

const deps: DeletionDependencies = {
  begin,
  async removeObject(name) {
    if (storageFails > 0) {
      storageFails--;
      throw new Error('storage unavailable');
    }
    removed.push(name);
    objects.delete(name); // absent already = success, like Storage remove()
  },
  finish,
};

const request = (overrides: Partial<DeleteRequest> = {}): DeleteRequest => ({ documentId: DOC, profileId: P, expectedVersion: 1, ...overrides });
const visibleToClients = (id: string) => {
  const d = documents.get(id);
  return !!d && !d.deletionPending; // RLS "read with access": not deletion_pending (download-document reads through it)
};

beforeEach(() => {
  profiles = new Map([
    [P, { creator: A, members: new Set([B]), deletionPending: false }],
    [Q, { creator: D, members: new Set(), deletionPending: false }],
  ]);
  documents = new Map([
    [DOC, { id: DOC, profileId: P, version: 1, storagePath: path(P, 'upload-doc-0001', 'report.pdf'), deletionPending: false }],
    [OTHER_DOC, { id: OTHER_DOC, profileId: P, version: 3, storagePath: path(P, 'upload-doc-0002', 'scan.png'), deletionPending: false }],
    [Q_DOC, { id: Q_DOC, profileId: Q, version: 1, storagePath: path(Q, 'upload-doc-0003', 'q.jpg'), deletionPending: false }],
  ]);
  objects = new Set([...documents.values()].map((d) => d.storagePath).concat(path(P, 'orphan-upload-01', 'left.png')));
  prescriptions = [
    { id: 'rx-1', profileId: P, version: 4, attachmentDocumentId: DOC, medicines: ['Synthetic A 5 mg', 'Synthetic B'] },
    { id: 'rx-2', profileId: P, version: 2, attachmentDocumentId: OTHER_DOC, medicines: ['Synthetic C'] },
  ];
  storageFails = 0;
  finishFails = 0;
  removed = [];
});

describe('authorised deletion', () => {
  it('creator: hides, removes exactly the document file, then deletes the row', async () => {
    await expect(runDocumentDeletion(deps, A, request())).resolves.toEqual({ ok: true, resumed: false, finished: 'deleted' });
    expect(documents.has(DOC)).toBe(false);
    expect(removed).toEqual([path(P, 'upload-doc-0001', 'report.pdf')]);
  });

  it('accepted member may delete too (contract S3)', async () => {
    await expect(runDocumentDeletion(deps, B, request())).resolves.toMatchObject({ ok: true });
  });

  it('leaves unrelated documents, files and orphans untouched', async () => {
    await runDocumentDeletion(deps, A, request());
    expect(documents.has(OTHER_DOC) && documents.has(Q_DOC)).toBe(true);
    expect(objects).toEqual(new Set([path(P, 'upload-doc-0002', 'scan.png'), path(Q, 'upload-doc-0003', 'q.jpg'), path(P, 'orphan-upload-01', 'left.png')]));
  });
});

describe('prescription integration (contract §1.11)', () => {
  it('keeps the prescription, clears only the deleted link and bumps that prescription once', async () => {
    await runDocumentDeletion(deps, A, request());
    expect(prescriptions[0]).toEqual({ id: 'rx-1', profileId: P, version: 5, attachmentDocumentId: null, medicines: ['Synthetic A 5 mg', 'Synthetic B'] });
    expect(prescriptions[1]).toEqual({ id: 'rx-2', profileId: P, version: 2, attachmentDocumentId: OTHER_DOC, medicines: ['Synthetic C'] });
  });

  it('a failed deletion leaves the prescription link and version unchanged', async () => {
    storageFails = 1;
    await runDocumentDeletion(deps, A, request());
    expect(prescriptions[0]).toMatchObject({ version: 4, attachmentDocumentId: DOC });
  });
});

describe('unauthorised callers change nothing and learn nothing', () => {
  it.each([
    ['pending invitee', C],
    ['outsider', D],
  ])('%s gets not_found', async (_who, actor) => {
    await expect(runDocumentDeletion(deps, actor, request())).resolves.toEqual({ ok: false, code: 'not_found', step: 'begin' });
    expect(visibleToClients(DOC)).toBe(true);
    expect(removed).toEqual([]);
  });

  it('a revoked (or departed) member gets not_found', async () => {
    profiles.get(P)!.members.delete(B);
    await expect(runDocumentDeletion(deps, B, request())).resolves.toMatchObject({ ok: false, code: 'not_found' });
    expect(documents.get(DOC)!.deletionPending).toBe(false);
  });

  it('cross-profile: a document id sent with another profile id is not_found, even for its own creator', async () => {
    await expect(runDocumentDeletion(deps, D, request({ documentId: DOC, profileId: Q }))).resolves.toMatchObject({ code: 'not_found' });
    await expect(runDocumentDeletion(deps, A, request({ documentId: Q_DOC, profileId: P }))).resolves.toMatchObject({ code: 'not_found' });
    expect(removed).toEqual([]);
  });

  it('a profile pending deletion refuses document deletion (its own workflow removes the files)', async () => {
    profiles.get(P)!.deletionPending = true;
    await expect(runDocumentDeletion(deps, A, request())).resolves.toMatchObject({ code: 'not_found' });
  });

  it('a missing document is not_found', async () => {
    await expect(runDocumentDeletion(deps, A, request({ documentId: '66666666-6666-4666-8666-666666666666' }))).resolves.toMatchObject({ code: 'not_found' });
  });
});

describe('versions', () => {
  it('a stale version is refused before anything is hidden', async () => {
    await expect(runDocumentDeletion(deps, A, request({ documentId: OTHER_DOC, expectedVersion: 2 }))).resolves.toEqual({ ok: false, code: 'stale_record', step: 'begin' });
    expect(documents.get(OTHER_DOC)).toMatchObject({ deletionPending: false, version: 3 });
    expect(removed).toEqual([]);
  });

  it('a pending deletion can only be resumed with the version it was started from', async () => {
    storageFails = 1;
    await runDocumentDeletion(deps, A, request()); // pending at version 2
    await expect(runDocumentDeletion(deps, A, request({ expectedVersion: 2 }))).resolves.toMatchObject({ code: 'stale_record' });
    await expect(runDocumentDeletion(deps, B, request({ expectedVersion: 1 }))).resolves.toMatchObject({ ok: true, resumed: true });
  });
});

describe('interruption and safe retry', () => {
  it('storage failure: the document stays hidden (and undownloadable) and the same request finishes it', async () => {
    storageFails = 1;
    await expect(runDocumentDeletion(deps, A, request())).resolves.toEqual({ ok: false, code: 'deletion_incomplete', step: 'storage' });
    expect(documents.has(DOC)).toBe(true);
    expect(visibleToClients(DOC)).toBe(false);
    expect(objects.has(path(P, 'upload-doc-0001', 'report.pdf'))).toBe(true);

    await expect(runDocumentDeletion(deps, A, request())).resolves.toEqual({ ok: true, resumed: true, finished: 'deleted' });
    expect(documents.has(DOC)).toBe(false);
  });

  it('interrupted finalisation (file already gone): the retry finishes without error', async () => {
    finishFails = 1;
    await expect(runDocumentDeletion(deps, A, request())).resolves.toMatchObject({ code: 'deletion_incomplete', step: 'finish' });
    expect(objects.has(path(P, 'upload-doc-0001', 'report.pdf'))).toBe(false);
    expect(visibleToClients(DOC)).toBe(false);
    await expect(runDocumentDeletion(deps, A, request())).resolves.toMatchObject({ ok: true, resumed: true });
  });

  it('a missing storage object counts as removed', async () => {
    objects.delete(path(P, 'upload-doc-0001', 'report.pdf'));
    await expect(runDocumentDeletion(deps, A, request())).resolves.toMatchObject({ ok: true, finished: 'deleted' });
  });

  it('access lost while pending: the revoked member can no longer resume it, the creator can', async () => {
    storageFails = 1;
    await runDocumentDeletion(deps, B, request());
    profiles.get(P)!.members.delete(B);
    await expect(runDocumentDeletion(deps, B, request())).resolves.toMatchObject({ code: 'not_found' });
    await expect(runDocumentDeletion(deps, A, request())).resolves.toMatchObject({ ok: true });
  });

  it('finish never deletes a row whose object is still present', async () => {
    documents.get(DOC)!.deletionPending = true;
    await expect(finish(DOC)).rejects.toThrow('storage_object_present');
    expect(documents.has(DOC)).toBe(true);
  });

  it('finish never deletes a live (not pending) document', async () => {
    objects.delete(path(P, 'upload-doc-0001', 'report.pdf'));
    await expect(finish(DOC)).rejects.toThrow('not_allowed');
    expect(documents.has(DOC)).toBe(true);
  });
});

describe('concurrent requests', () => {
  it('two simultaneous deletions of the same version both end with the document deleted once', async () => {
    const [first, second] = await Promise.all([runDocumentDeletion(deps, A, request()), runDocumentDeletion(deps, B, request())]);
    expect([first, second]).toEqual(
      expect.arrayContaining([
        { ok: true, resumed: false, finished: 'deleted' },
        { ok: true, resumed: true, finished: 'already_deleted' },
      ]),
    );
    expect(prescriptions[0].version).toBe(5); // bumped exactly once
  });

  it('a deletion racing an edit: whoever locks second sees a stale version and changes nothing', async () => {
    documents.get(DOC)!.version = 2; // update_document_details committed first
    await expect(runDocumentDeletion(deps, A, request())).resolves.toMatchObject({ code: 'stale_record' });
    expect(objects.has(path(P, 'upload-doc-0001', 'report.pdf'))).toBe(true);
  });
});

describe('the storage path guard', () => {
  it('never removes anything outside the document\'s profile folder', async () => {
    const evil: DeletionDependencies = { ...deps, begin: async () => ({ storagePath: `${Q}/upload-doc-0003/q.jpg`, resumed: false }) };
    await expect(runDocumentDeletion(evil, A, request())).resolves.toEqual({ ok: false, code: 'unknown', step: 'path' });
    expect(removed).toEqual([]);
  });

  it.each([`${P}/../x/y`, `${P}/short/x`, `${P}/upload-doc-0001/..`, `${P}/upload-doc-0001/a/b`, 42, null])('rejects %p', (bad) => {
    expect(isPathOfProfile(bad, P)).toBe(false);
  });
  it('accepts the bucket layout', () => {
    expect(isPathOfProfile(`${P}/upload-doc-0001/report.pdf`, P)).toBe(true);
  });
});

describe('request parsing and responses', () => {
  it('accepts only documentId, profileId and an integer version; a sent path is ignored', () => {
    expect(parseDeleteRequest(JSON.stringify({ documentId: DOC.toUpperCase(), profileId: P, expectedVersion: 3, storagePath: 'x/y/z' }))).toEqual({
      documentId: DOC,
      profileId: P,
      expectedVersion: 3,
    });
  });

  it.each([
    '',
    'not json',
    '[]',
    JSON.stringify({ documentId: 'x', profileId: P, expectedVersion: 1 }),
    JSON.stringify({ documentId: DOC, expectedVersion: 1 }),
    JSON.stringify({ documentId: DOC, profileId: P, expectedVersion: 0 }),
    JSON.stringify({ documentId: DOC, profileId: P, expectedVersion: 1.5 }),
    JSON.stringify({ documentId: DOC, profileId: P, expectedVersion: '1' }),
    JSON.stringify({ documentId: DOC, profileId: P, expectedVersion: 1, pad: 'x'.repeat(2000) }),
  ])('rejects malformed body #%#', (text) => {
    expect(parseDeleteRequest(text)).toBeNull();
  });

  it('maps database messages and HTTP statuses', () => {
    expect(codeFromRpcError({ message: 'not_found' })).toBe('not_found');
    expect(codeFromRpcError({ message: 'stale_record' })).toBe('stale_record');
    expect(codeFromRpcError({ message: 'not_allowed' })).toBe('not_allowed');
    expect(codeFromRpcError({ message: 'validation:Choose a document.' })).toBe('validation');
    expect(codeFromRpcError({ message: 'permission denied for function begin_document_deletion' })).toBe('unknown');
    expect([statusFor('validation'), statusFor('auth'), statusFor('not_allowed'), statusFor('not_found'), statusFor('stale_record'), statusFor('deletion_incomplete'), statusFor('unknown')]).toEqual([
      400, 401, 403, 404, 409, 503, 500,
    ]);
  });

  it('an unexpected (non-RPC) failure in begin is reported as unknown, with nothing changed', async () => {
    const broken: DeletionDependencies = { ...deps, begin: async () => Promise.reject(new Error('socket hang up')) };
    await expect(runDocumentDeletion(broken, A, request())).resolves.toEqual({ ok: false, code: 'unknown', step: 'begin' });
    expect(visibleToClients(DOC)).toBe(true);
  });
});
