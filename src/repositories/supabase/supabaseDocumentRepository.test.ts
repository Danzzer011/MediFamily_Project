import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { AppError } from '../../models/errors';
import { MAX_DOCUMENT_BYTES, type PickedFile } from '../../models/MedicalDocument';
import { demoDocumentRepository } from '../demo/demoDocumentRepository';
import { selectDocumentRepository, type DocumentDetails } from '../documentRepository';
import {
  DELETE_CONNECTION_LOST_MESSAGE,
  DELETE_FAILED_MESSAGE,
  DELETE_NOT_AVAILABLE_MESSAGE,
  DELETION_INCOMPLETE_MESSAGE,
  type DocumentRow,
  SAVE_AFTER_UPLOAD_FAILED_MESSAGE,
  supabaseDocumentRepository as repository,
  toMedicalDocument,
} from './supabaseDocumentRepository';

// ---- a fake Supabase client: records every call, answers from queued results ----
type Result = { data: unknown; error: unknown };
type Call = [string, unknown[]];

const mockState = {
  signedIn: true,
  results: [] as Result[], // answers for table queries, in order
  queries: [] as Call[][], // one list of calls per table query
  upload: jest.fn<(path: string, body: unknown, options: unknown) => Promise<Result>>(),
  storageRemove: jest.fn(),
  rpc: jest.fn<(name: string, args: unknown) => Promise<Result>>(),
  nextUuid: '11111111-2222-4333-8444-555555555555',
};

function mockQueryBuilder() {
  const calls: Call[] = [];
  mockState.queries.push(calls);
  const next = () => Promise.resolve(mockState.results.shift() ?? { data: null, error: null });
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'order', 'insert']) {
    builder[method] = (...args: unknown[]) => {
      calls.push([method, args]);
      return builder;
    };
  }
  builder.maybeSingle = () => (calls.push(['maybeSingle', []]), next());
  builder.single = () => (calls.push(['single', []]), next());
  builder.then = (resolve: (r: Result) => unknown, reject: (e: unknown) => unknown) => next().then(resolve, reject);
  return builder;
}

const mockClient = {
  from: (table: string) => {
    const builder = mockQueryBuilder();
    mockState.queries[mockState.queries.length - 1].unshift(['from', [table]]);
    return builder;
  },
  rpc: (name: string, args: unknown) => mockState.rpc(name, args),
  storage: {
    from: (bucket: string) => ({
      upload: (path: string, body: unknown, options: unknown) => mockState.upload(path, body, { bucket, ...(options as object) }),
      remove: mockState.storageRemove,
      download: () => {
        throw new Error('direct storage download must not be used');
      },
      createSignedUrl: () => {
        throw new Error('signed URLs must not be used');
      },
      getPublicUrl: () => {
        throw new Error('public URLs must not be used');
      },
    }),
  },
  auth: {
    getSession: async () => ({ data: { session: mockState.signedIn ? { access_token: 'test-access-token', user: { id: 'user-1' } } : null } }),
  },
};

jest.mock('../../config/supabase', () => {
  const { AppError: MockAppError } = jest.requireActual<typeof import('../../models/errors')>('../../models/errors');
  return {
    getSupabase: () => mockClient,
    requireUserId: async () => {
      if (!mockState.signedIn) throw new MockAppError('auth', 'Your session has ended. Please log in again.');
      return 'user-1';
    },
  };
});
jest.mock('expo-crypto', () => ({ randomUUID: () => mockState.nextUuid }));

// ---- fetch: picked files and the download function ----
type FunctionAnswer = { status: number; body?: Uint8Array; headers?: Record<string, string> } | 'network-error' | 'broken-body';
const files = new Map<string, ArrayBuffer | 'unreadable'>();
let functionAnswer: FunctionAnswer = { status: 500 };
const fetchMock = jest.fn(async (input: unknown, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
  const url = String(input);
  if (!url.includes('/functions/v1/')) {
    const bytes = files.get(url);
    if (bytes === undefined || bytes === 'unreadable') throw new TypeError('Network request failed');
    return { ok: true, status: 200, arrayBuffer: async () => bytes, headers: new Map() };
  }
  void init;
  if (functionAnswer === 'network-error') throw new TypeError('Network request failed');
  if (functionAnswer === 'broken-body') {
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => Promise.reject(new TypeError('Network request failed')) };
  }
  const answer = functionAnswer;
  const body = answer.body ?? new Uint8Array();
  const headers = new Map(Object.entries({ 'content-length': String(body.byteLength), ...(answer.headers ?? {}) }).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: answer.status === 200,
    status: answer.status,
    headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    json: async () => JSON.parse(new TextDecoder().decode(body)),
  };
});
(globalThis as { fetch: unknown }).fetch = fetchMock;

// ---- test data (synthetic) ----
const PROFILE = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OTHER_PROFILE = 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const DOC_ID = '12345678-1234-4234-8234-123456789abc';
const details: DocumentDetails = { title: '  Synthetic scan  ', category: 'scan', relevantDate: '2026-12-01' };

function row(overrides: Partial<DocumentRow> = {}): DocumentRow {
  return {
    id: DOC_ID,
    version: 1,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    profile_id: PROFILE,
    title: 'Synthetic scan',
    category: 'scan',
    relevant_date: '2026-12-01',
    storage_path: `${PROFILE}/${mockState.nextUuid}/scan.jpg`,
    original_file_name: 'scan.jpg',
    mime_type: 'image/jpeg',
    ...overrides,
  };
}

function pickedFile(uri: string, size: number, mimeType = 'image/jpeg', fileName = 'scan.jpg'): PickedFile {
  files.set(uri, new ArrayBuffer(size));
  return { uri, fileName, mimeType };
}

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('expected the call to fail');
}

function functionCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes('/functions/v1/'));
}

beforeEach(() => {
  mockState.signedIn = true;
  mockState.results = [];
  mockState.queries = [];
  mockState.upload.mockReset().mockResolvedValue({ data: { path: 'x' }, error: null });
  mockState.storageRemove.mockReset();
  mockState.rpc.mockReset();
  fetchMock.mockClear();
  files.clear();
  functionAnswer = { status: 500 };
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'test-publishable-key';
});

describe('toMedicalDocument', () => {
  it('maps a database row to the app model', () => {
    expect(toMedicalDocument(row())).toEqual({
      id: DOC_ID,
      version: 1,
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
      profileId: PROFILE,
      title: 'Synthetic scan',
      category: 'scan',
      relevantDate: '2026-12-01',
      storagePath: `${PROFILE}/${mockState.nextUuid}/scan.jpg`,
      originalFileName: 'scan.jpg',
      mimeType: 'image/jpeg',
    });
  });

  it('shows an unknown category as "other"', () => {
    expect(toMedicalDocument(row({ category: 'unexpected' })).category).toBe('other');
  });
});

describe('list and get', () => {
  it('lists only the documents of the asked profile, newest first', async () => {
    mockState.results.push({ data: [row(), row({ id: 'second', version: 3 })], error: null });
    const list = await repository.list(PROFILE);
    expect(list.map((d) => d.id)).toEqual([DOC_ID, 'second']);
    expect(mockState.queries[0]).toEqual(
      expect.arrayContaining([
        ['from', ['medical_documents']],
        ['eq', ['profile_id', PROFILE]],
        ['order', ['relevant_date', { ascending: false }]],
        ['order', ['created_at', { ascending: false }]],
      ]),
    );
  });

  it('returns an empty list when the profile has no visible documents', async () => {
    mockState.results.push({ data: [], error: null });
    expect(await repository.list(PROFILE)).toEqual([]);
  });

  it('gets one document of this profile', async () => {
    mockState.results.push({ data: row({ version: 2 }), error: null });
    const found = await repository.get(PROFILE, DOC_ID);
    expect(found?.version).toBe(2);
    expect(mockState.queries[0]).toEqual(expect.arrayContaining([['eq', ['profile_id', PROFILE]], ['eq', ['id', DOC_ID]]]));
  });

  it('returns null for a missing, inaccessible or other-profile document', async () => {
    // RLS hides rows the caller cannot read, and the profile filter hides other profiles' documents
    mockState.results.push({ data: null, error: null });
    expect(await repository.get(OTHER_PROFILE, DOC_ID)).toBeNull();
    expect(mockState.queries[0]).toEqual(expect.arrayContaining([['eq', ['profile_id', OTHER_PROFILE]]]));
  });

  it('asks a signed-out user to log in and reads nothing', async () => {
    mockState.signedIn = false;
    expect((await rejection(repository.list(PROFILE))).code).toBe('auth');
    expect(mockState.queries).toHaveLength(0);
  });

  it('maps database errors with the shared mapping', async () => {
    mockState.results.push({ data: null, error: { message: 'Failed to fetch' } });
    expect((await rejection(repository.list(PROFILE))).code).toBe('offline');
  });
});

describe('create: file checks before anything is uploaded', () => {
  it('normalises image/jpg to image/jpeg and uploads with upsert false to {profile}/{upload}/{name}', async () => {
    const file = pickedFile('file:///synthetic/photo one.jpg', 1234, 'image/jpg', 'photo one.JPG');
    mockState.results.push({ data: row({ original_file_name: 'photo one.JPG' }), error: null });
    const created = await repository.create(PROFILE, details, file);

    expect(mockState.upload).toHaveBeenCalledTimes(1);
    const [path, body, options] = mockState.upload.mock.calls[0];
    expect(path).toBe(`${PROFILE}/${mockState.nextUuid}/photo_one.jpg`);
    expect((body as ArrayBuffer).byteLength).toBe(1234);
    expect(options).toEqual({ bucket: 'medical-documents', contentType: 'image/jpeg', upsert: false });

    const insert = mockState.queries[0].find(([method]) => method === 'insert');
    expect(insert?.[1][0]).toEqual({
      profile_id: PROFILE,
      title: 'Synthetic scan',
      category: 'scan',
      relevant_date: '2026-12-01',
      storage_path: `${PROFILE}/${mockState.nextUuid}/photo_one.jpg`,
      original_file_name: 'photo one.JPG',
      mime_type: 'image/jpeg',
    });
    expect(created.id).toBe(DOC_ID);
  });

  it.each([
    ['image/heif', 'scan.heif'],
    ['image/gif', 'scan.gif'],
    ['text/plain', 'notes.txt'],
  ])('rejects %s without reading or uploading', async (mimeType, fileName) => {
    const file = pickedFile('file:///synthetic/unsupported', 100, mimeType, fileName);
    const error = await rejection(repository.create(PROFILE, details, file));
    expect(error.code).toBe('validation');
    expect(error.message).toMatch(/not supported/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockState.upload).not.toHaveBeenCalled();
  });

  it('rejects an empty file by its real size', async () => {
    const error = await rejection(repository.create(PROFILE, details, pickedFile('file:///synthetic/empty.jpg', 0)));
    expect(error.code).toBe('validation');
    expect(error.message).toMatch(/empty/);
    expect(mockState.upload).not.toHaveBeenCalled();
  });

  it('accepts a file of exactly 10,485,760 bytes', async () => {
    mockState.results.push({ data: row(), error: null });
    await repository.create(PROFILE, details, pickedFile('file:///synthetic/max.jpg', MAX_DOCUMENT_BYTES));
    expect((mockState.upload.mock.calls[0][1] as ArrayBuffer).byteLength).toBe(10485760);
  });

  it('rejects a file of 10,485,761 bytes before uploading', async () => {
    const error = await rejection(repository.create(PROFILE, details, pickedFile('file:///synthetic/big.jpg', MAX_DOCUMENT_BYTES + 1)));
    expect(error.code).toBe('validation');
    expect(error.message).toMatch(/larger than 10 MB/);
    expect(mockState.upload).not.toHaveBeenCalled();
  });

  it('reports a file that cannot be read', async () => {
    files.set('file:///synthetic/gone.jpg', 'unreadable');
    const error = await rejection(repository.create(PROFILE, details, { uri: 'file:///synthetic/gone.jpg', fileName: 'gone.jpg', mimeType: 'image/jpeg' }));
    expect(error.code).toBe('validation');
    expect(mockState.upload).not.toHaveBeenCalled();
  });

  it('refuses a second submission of the same file while the first is still running', async () => {
    const file = pickedFile('file:///synthetic/double.jpg', 500);
    let finishUpload: (r: Result) => void = () => undefined;
    mockState.upload.mockImplementationOnce(() => new Promise<Result>((resolve) => (finishUpload = resolve)));
    mockState.results.push({ data: row(), error: null });

    const first = repository.create(PROFILE, details, file);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = await rejection(repository.create(PROFILE, details, file));
    expect(second.code).toBe('validation');
    expect(second.message).toMatch(/already being saved/);

    finishUpload({ data: { path: 'x' }, error: null });
    await first;
    expect(mockState.upload).toHaveBeenCalledTimes(1);
  });
});

describe('create: failures after the checks', () => {
  it('shows a storage size refusal as a validation message and saves no row', async () => {
    mockState.upload.mockResolvedValueOnce({ data: null, error: { message: 'The object exceeded the maximum allowed size', statusCode: '413' } });
    const error = await rejection(repository.create(PROFILE, details, pickedFile('file:///synthetic/a.jpg', 10)));
    expect(error.code).toBe('validation');
    expect(mockState.queries).toHaveLength(0);
  });

  it('shows a storage type refusal as unsupported', async () => {
    mockState.upload.mockResolvedValueOnce({ data: null, error: { message: 'mime type image/jpeg is not supported', statusCode: '415' } });
    expect((await rejection(repository.create(PROFILE, details, pickedFile('file:///synthetic/b.jpg', 10)))).message).toMatch(/not supported/);
  });

  it('maps other upload failures (e.g. no access) and saves no row', async () => {
    mockState.upload.mockResolvedValueOnce({ data: null, error: { message: 'new row violates row-level security policy', statusCode: '403' } });
    expect((await rejection(repository.create(PROFILE, details, pickedFile('file:///synthetic/c.jpg', 10)))).code).toBe('not_allowed');
    expect(mockState.queries).toHaveLength(0);
  });

  it.each([
    [{ name: 'StorageApiError', message: 'signature verification failed', status: 400, statusCode: '403' }, 'auth', 'session has ended'],
    [{ name: 'StorageApiError', message: 'database error, code: P0001', status: 500, statusCode: '500' }, 'unknown', 'Something went wrong'],
    [{ message: 'Unauthorized', statusCode: '401' }, 'auth', 'session has ended'],
    [{ message: 'Token invalid', status: 401 }, 'auth', 'session has ended'],
    [{ message: 'Access denied', statusCode: '403' }, 'not_allowed', 'not allowed'],
    [{ message: 'Forbidden', status: 403 }, 'not_allowed', 'not allowed'],
    [{ message: 'validation:Choose a new upload name.', statusCode: '400' }, 'validation', 'Choose a new upload name.'],
  ])('maps storage error %j to %s', async (storageError, expectedCode, expectedMessagePart) => {
    mockState.upload.mockResolvedValueOnce({ data: null, error: storageError });
    const error = await rejection(repository.create(PROFILE, details, pickedFile('file:///synthetic/mapped.jpg', 10)));
    expect(error.code).toBe(expectedCode);
    expect(error.message).toContain(expectedMessagePart);
    expect(mockState.queries).toHaveLength(0);
  });

  it('says clearly when the file was uploaded but the row could not be saved, and deletes nothing', async () => {
    mockState.results.push({ data: null, error: { code: '23514', message: 'new row violates check constraint' } });
    const error = await rejection(repository.create(PROFILE, details, pickedFile('file:///synthetic/d.jpg', 10)));
    expect(error.code).toBe('unknown');
    expect(error.message).toContain(SAVE_AFTER_UPLOAD_FAILED_MESSAGE);
    expect(mockState.upload).toHaveBeenCalledTimes(1);
    expect(mockState.storageRemove).not.toHaveBeenCalled();
  });

  it('keeps an access refusal on the row insert as not_allowed', async () => {
    mockState.results.push({ data: null, error: { code: '42501', message: 'new row violates row-level security policy' } });
    const error = await rejection(repository.create(PROFILE, details, pickedFile('file:///synthetic/e.jpg', 10)));
    expect(error.code).toBe('not_allowed');
    expect(error.message).toContain('uploaded');
    expect(mockState.storageRemove).not.toHaveBeenCalled();
  });

  it('allows the same file again after a failed attempt', async () => {
    const file = pickedFile('file:///synthetic/retry.jpg', 10);
    mockState.upload.mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } });
    expect((await rejection(repository.create(PROFILE, details, file))).code).toBe('offline');
    mockState.results.push({ data: row(), error: null });
    await expect(repository.create(PROFILE, details, file)).resolves.toBeDefined();
  });
});

describe('updateDetails', () => {
  const changed: DocumentDetails = { title: 'Renamed', category: 'lab_report', relevantDate: '2026-11-30' };

  it('calls update_document_details with the loaded version and returns the new version', async () => {
    mockState.results.push({ data: row(), error: null });
    mockState.rpc.mockResolvedValueOnce({ data: row({ version: 2, title: 'Renamed', category: 'lab_report' }), error: null });
    const updated = await repository.updateDetails(PROFILE, DOC_ID, 1, changed);
    expect(mockState.rpc).toHaveBeenCalledWith('update_document_details', {
      p_document_id: DOC_ID,
      p_expected_version: 1,
      p_title: 'Renamed',
      p_category: 'lab_report',
      p_relevant_date: '2026-11-30',
    });
    expect(updated.version).toBe(2);
  });

  it('reports stale_record when the version is outdated', async () => {
    mockState.results.push({ data: row({ version: 2 }), error: null });
    mockState.rpc.mockResolvedValueOnce({ data: null, error: { message: 'stale_record' } });
    expect((await rejection(repository.updateDetails(PROFILE, DOC_ID, 1, changed))).code).toBe('stale_record');
  });

  it('reports not_found for a document of another profile and never calls the function', async () => {
    mockState.results.push({ data: null, error: null });
    expect((await rejection(repository.updateDetails(OTHER_PROFILE, DOC_ID, 1, changed))).code).toBe('not_found');
    expect(mockState.rpc).not.toHaveBeenCalled();
  });

  it('reports not_found when the function no longer finds the document', async () => {
    mockState.results.push({ data: row(), error: null });
    mockState.rpc.mockResolvedValueOnce({ data: null, error: { message: 'not_found' } });
    expect((await rejection(repository.updateDetails(PROFILE, DOC_ID, 1, changed))).code).toBe('not_found');
  });

  it('shows the server validation message', async () => {
    mockState.results.push({ data: row(), error: null });
    mockState.rpc.mockResolvedValueOnce({ data: null, error: { message: 'validation:Enter a title.' } });
    expect((await rejection(repository.updateDetails(PROFILE, DOC_ID, 1, changed))).message).toBe('Enter a title.');
  });
});

describe('remove', () => {
  it('says deletion is not available yet and changes nothing (until the backend is deployed and enabled)', async () => {
    delete process.env.EXPO_PUBLIC_DOCUMENT_DELETION;
    const error = await rejection(repository.remove(PROFILE, DOC_ID, 1));
    expect(error.code).toBe('not_allowed');
    expect(error.message).toBe(DELETE_NOT_AVAILABLE_MESSAGE);
    expect(mockState.queries).toHaveLength(0);
    expect(mockState.rpc).not.toHaveBeenCalled();
    expect(mockState.storageRemove).not.toHaveBeenCalled();
  });
});

describe('remove through delete-document (enabled after deployment)', () => {
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  beforeEach(() => {
    process.env.EXPO_PUBLIC_DOCUMENT_DELETION = 'enabled';
  });
  afterEach(() => {
    delete process.env.EXPO_PUBLIC_DOCUMENT_DELETION;
  });

  it('calls only the delete-document function with id, profile and version (never a path), then reports success', async () => {
    functionAnswer = { status: 200, body: json({ deleted: true }) };
    await expect(repository.remove(PROFILE, DOC_ID, 4)).resolves.toBeUndefined();
    const [url, init] = functionCalls()[0] as [string, { method: string; headers: Record<string, string>; body: string }];
    expect(url).toMatch(/\/functions\/v1\/delete-document$/);
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer test-access-token');
    expect(JSON.parse(init.body)).toEqual({ documentId: DOC_ID, profileId: PROFILE, expectedVersion: 4 });
    expect(init.body).not.toMatch(/storage|path/i);
    // no direct table or storage changes from the app
    expect(mockState.queries).toHaveLength(0);
    expect(mockState.rpc).not.toHaveBeenCalled();
    expect(mockState.storageRemove).not.toHaveBeenCalled();
  });

  it.each([
    [400, 'validation'],
    [401, 'auth'],
    [403, 'not_allowed'],
    [404, 'not_found'],
    [409, 'stale_record'],
    [500, 'unknown'],
  ])('maps HTTP %i to %s', async (status, code) => {
    functionAnswer = { status, body: json({ error: 'x' }) };
    expect((await rejection(repository.remove(PROFILE, DOC_ID, 1))).code).toBe(code);
  });

  it('an interrupted deletion (503) says it did not finish and can be completed by trying again', async () => {
    functionAnswer = { status: 503, body: json({ error: 'deletion_incomplete' }) };
    const error = await rejection(repository.remove(PROFILE, DOC_ID, 2));
    expect(error).toMatchObject({ code: 'unknown', message: DELETION_INCOMPLETE_MESSAGE });
    functionAnswer = { status: 200, body: json({ deleted: true }) };
    await expect(repository.remove(PROFILE, DOC_ID, 2)).resolves.toBeUndefined(); // same version resumes
    expect(JSON.parse((functionCalls()[1] as [string, { body: string }])[1].body).expectedVersion).toBe(2);
  });

  it('never claims success or failure when the connection drops', async () => {
    functionAnswer = 'network-error';
    expect(await rejection(repository.remove(PROFILE, DOC_ID, 1))).toMatchObject({ code: 'offline', message: DELETE_CONNECTION_LOST_MESSAGE });
    functionAnswer = 'broken-body';
    expect(await rejection(repository.remove(PROFILE, DOC_ID, 1))).toMatchObject({ code: 'offline', message: DELETE_CONNECTION_LOST_MESSAGE });
  });

  it('treats a gateway 503 as uncertain until the function confirms the document is pending', async () => {
    functionAnswer = { status: 503, body: json({ error: 'gateway_unavailable' }) };
    expect(await rejection(repository.remove(PROFILE, DOC_ID, 1))).toMatchObject({
      code: 'offline',
      message: DELETE_CONNECTION_LOST_MESSAGE,
    });
  });

  it('does not treat a 200 without {"deleted": true} as success', async () => {
    functionAnswer = { status: 200, body: json({}) };
    expect(await rejection(repository.remove(PROFILE, DOC_ID, 1))).toMatchObject({ code: 'unknown', message: DELETE_FAILED_MESSAGE });
  });

  it('asks to log in again without a session, before any request', async () => {
    mockState.signedIn = false;
    expect((await rejection(repository.remove(PROFILE, DOC_ID, 1))).code).toBe('auth');
    expect(functionCalls()).toHaveLength(0);
  });

  it('demo mode keeps its own deletion, untouched by the switch', () => {
    expect(selectDocumentRepository('demo')).toBe(demoDocumentRepository);
    expect(demoDocumentRepository.remove).not.toBe(repository.remove);
  });
});

describe('downloadFile', () => {
  const content = Uint8Array.from({ length: 4096 }, (_, i) => (i * 31 + 7) % 256);

  it('returns the exact bytes from the download-document function, sending only the document id', async () => {
    mockState.results.push({ data: row(), error: null });
    functionAnswer = { status: 200, body: content, headers: { 'content-type': 'image/jpeg' } };
    const result = await repository.downloadFile(PROFILE, DOC_ID);

    expect(new Uint8Array(result.bytes)).toEqual(content);
    expect(result).toMatchObject({ mimeType: 'image/jpeg', fileName: 'scan.jpg' });
    const [url, init] = functionCalls()[0] as [string, { method: string; headers: Record<string, string>; body: string }];
    expect(url).toMatch(/\/functions\/v1\/download-document$/);
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer test-access-token');
    expect(JSON.parse(init.body)).toEqual({ documentId: DOC_ID });
  });

  it('never calls the function for a document of another profile', async () => {
    mockState.results.push({ data: null, error: null });
    expect((await rejection(repository.downloadFile(OTHER_PROFILE, DOC_ID))).code).toBe('not_found');
    expect(functionCalls()).toHaveLength(0);
  });

  it.each([
    [400, 'validation'],
    [401, 'auth'],
    [404, 'not_found'],
    [500, 'unknown'],
    [503, 'unknown'],
  ])('maps HTTP %i to %s', async (status, code) => {
    mockState.results.push({ data: row(), error: null });
    functionAnswer = { status, body: new TextEncoder().encode('{"error":"x"}') };
    expect((await rejection(repository.downloadFile(PROFILE, DOC_ID))).code).toBe(code);
  });

  it('reports a network failure as offline', async () => {
    mockState.results.push({ data: row(), error: null });
    functionAnswer = 'network-error';
    expect((await rejection(repository.downloadFile(PROFILE, DOC_ID))).code).toBe('offline');
  });

  it('refuses an incomplete download', async () => {
    mockState.results.push({ data: row(), error: null });
    functionAnswer = { status: 200, body: content, headers: { 'content-length': '5000' } };
    expect((await rejection(repository.downloadFile(PROFILE, DOC_ID))).code).toBe('unknown');
  });

  it('asks a signed-out user to log in without calling the function', async () => {
    mockState.signedIn = false;
    expect((await rejection(repository.downloadFile(PROFILE, DOC_ID))).code).toBe('auth');
    expect(functionCalls()).toHaveLength(0);
  });
});

describe('selectDocumentRepository', () => {
  it('uses the Supabase adapter only in supabase mode', () => {
    expect(selectDocumentRepository('supabase')).toBe(repository);
    expect(selectDocumentRepository('demo')).toBe(demoDocumentRepository);
  });
});
