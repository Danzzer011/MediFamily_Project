// delete-document: request parsing, error mapping and the deletion steps, without any Deno or
// network code, so every rule can be unit tested (index.ts wires in the real clients).
//
// Steps (contract §6.4):
//   1. begin_document_deletion(actor, document, profile, expectedVersion)   [service role RPC]
//      -> checks the actor's current access, rejects stale versions, marks deletion_pending,
//         returns the storage path FROM THE ROW (the client never sends a path)
//   2. remove that one object from the medical-documents bucket            [service role]
//      -> an object that is already gone counts as removed
//   3. finish_document_deletion(document)                                   [service role RPC]
//      -> deletes the row only if it is pending and its object is confirmed absent
// Any failure after step 1 leaves the document pending and hidden; repeating the same request
// resumes (begin's retry path). Success is reported only after step 3.

export const BUCKET = 'medical-documents';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_BODY_BYTES = 1024;

export type DeleteRequest = { documentId: string; profileId: string; expectedVersion: number };

export type DeleteErrorCode =
  | 'validation'
  | 'auth'
  | 'not_allowed'
  | 'not_found'
  | 'stale_record'
  | 'deletion_incomplete'
  | 'method_not_allowed'
  | 'unknown';

export function statusFor(code: DeleteErrorCode): number {
  switch (code) {
    case 'validation':
      return 400;
    case 'auth':
      return 401;
    case 'not_allowed':
      return 403;
    case 'not_found':
      return 404;
    case 'method_not_allowed':
      return 405;
    case 'stale_record':
      return 409;
    case 'deletion_incomplete':
      return 503;
    default:
      return 500;
  }
}

/** Only documentId, profileId (UUIDs) and expectedVersion (integer >= 1). Anything else, including a path, is ignored. */
export function parseDeleteRequest(text: string): DeleteRequest | null {
  if (text.length > MAX_BODY_BYTES) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object') return null;
  const { documentId, profileId, expectedVersion } = body as Record<string, unknown>;
  if (typeof documentId !== 'string' || !UUID.test(documentId)) return null;
  if (typeof profileId !== 'string' || !UUID.test(profileId)) return null;
  if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1 || expectedVersion > 2147483647) {
    return null;
  }
  return { documentId: documentId.toLowerCase(), profileId: profileId.toLowerCase(), expectedVersion };
}

/** The storage path from begin must be inside the document's own profile folder. */
export function isPathOfProfile(path: unknown, profileId: string): path is string {
  return (
    typeof path === 'string' &&
    path.length <= 1024 &&
    path.startsWith(`${profileId}/`) &&
    /^[0-9a-f-]{36}\/[A-Za-z0-9_-]{8,64}\/[^/]{1,255}$/.test(path) &&
    !['.', '..'].includes(path.split('/')[2])
  );
}

/** Our database functions raise plain messages: 'not_found', 'stale_record', 'validation:…', … */
export function codeFromRpcError(error: { message?: unknown } | null | undefined): DeleteErrorCode {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (message === 'not_found') return 'not_found';
  if (message === 'stale_record') return 'stale_record';
  if (message === 'not_allowed') return 'not_allowed';
  if (message.startsWith('validation')) return 'validation';
  return 'unknown';
}

export type DeletionDependencies = {
  begin(actorId: string, request: DeleteRequest): Promise<{ storagePath: unknown; resumed: boolean }>;
  /** Removes one object; resolves when it is gone or was already absent; throws on failure. */
  removeObject(path: string): Promise<void>;
  finish(documentId: string): Promise<'deleted' | 'already_deleted'>;
};

export class RpcError extends Error {}

export type DeletionOutcome =
  | { ok: true; resumed: boolean; finished: 'deleted' | 'already_deleted' }
  | { ok: false; code: DeleteErrorCode; step: 'begin' | 'path' | 'storage' | 'finish' };

export async function runDocumentDeletion(deps: DeletionDependencies, actorId: string, request: DeleteRequest): Promise<DeletionOutcome> {
  // 1. authorise + mark pending (nothing has changed if this fails)
  let begun: { storagePath: unknown; resumed: boolean };
  try {
    begun = await deps.begin(actorId, request);
  } catch (error) {
    return { ok: false, code: error instanceof RpcError ? codeFromRpcError(error) : 'unknown', step: 'begin' };
  }

  // never touch an object outside the document's own profile folder
  if (!isPathOfProfile(begun.storagePath, request.profileId)) {
    return { ok: false, code: 'unknown', step: 'path' };
  }

  // 2. the file (the row stays pending and hidden if this fails; a retry resumes)
  try {
    await deps.removeObject(begun.storagePath);
  } catch {
    return { ok: false, code: 'deletion_incomplete', step: 'storage' };
  }

  // 3. the row, only once the object is confirmed absent (checked again inside the RPC)
  try {
    const finished = await deps.finish(request.documentId);
    return { ok: true, resumed: begun.resumed, finished };
  } catch {
    return { ok: false, code: 'deletion_incomplete', step: 'finish' };
  }
}

/** Headers on every response: never cached, never sniffed. */
export function noStoreHeaders(): Record<string, string> {
  return {
    'Cache-Control': 'private, no-store, max-age=0',
    Pragma: 'no-cache',
    Expires: '0',
    Vary: 'Authorization',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Referrer-Policy': 'no-referrer',
  };
}

/** CORS for the app (bearer tokens only, no cookies). */
export function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Max-Age': '600',
  };
}
