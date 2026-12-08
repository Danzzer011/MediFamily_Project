// delete-profile: request parsing, error mapping and the deletion steps, without any Deno or
// network code, so every rule can be unit tested (index.ts wires in the real clients).
// Same contract as Mohab's delete-document (Task 13); the small helpers are copied on purpose so
// the two functions can be deployed and changed independently.
//
// Steps:
//   1. begin_profile_deletion(actor, profile, expectedVersion)               [service role RPC]
//      -> creator only, rejects stale versions, marks the profile and its documents pending,
//         retires a batch of the profile's file names and returns those that still exist
//   2. remove those objects from the medical-documents bucket                [service role]
//      (at most 100 per call; an object that is already gone counts as removed)
//   3. while begin reported more names: back to 1 (same request = the retry path)
//   4. finish_profile_deletion(profile)                                      [service role RPC]
//      -> deletes the profile (and everything that cascades from it) only if it is pending and no
//         file of it is left
// Any failure after step 1 leaves the profile pending and hidden; repeating the same request resumes.
// Success is reported only after step 4.

export const BUCKET = 'medical-documents';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_BODY_BYTES = 1024;
export const REMOVE_BATCH = 100;
export const MAX_ROUNDS = 25;

export type DeleteProfileRequest = { profileId: string; expectedVersion: number };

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

/** Only profileId (UUID) and expectedVersion (integer >= 1). Anything else is ignored. */
export function parseDeleteProfileRequest(text: string): DeleteProfileRequest | null {
  if (text.length > MAX_BODY_BYTES) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object') return null;
  const { profileId, expectedVersion } = body as Record<string, unknown>;
  if (typeof profileId !== 'string' || !UUID.test(profileId)) return null;
  if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1 || expectedVersion > 2147483647) {
    return null;
  }
  return { profileId: profileId.toLowerCase(), expectedVersion };
}

/** An object name from begin must be inside the profile's own folder, with no empty, '.' or '..' part. */
export function isObjectOfProfile(name: unknown, profileId: string): name is string {
  if (typeof name !== 'string' || name.length > 1024 || !name.startsWith(`${profileId}/`)) return false;
  if (name.includes('\\')) return false;
  const parts = name.split('/');
  return parts.length >= 2 && parts.every((part) => part !== '' && part !== '.' && part !== '..');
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

export type BeginResult = { objectNames: unknown; more: unknown; resumed: boolean };

export type ProfileDeletionDependencies = {
  begin(actorId: string, request: DeleteProfileRequest): Promise<BeginResult>;
  /** Removes these objects; resolves when they are gone or were already absent; throws on failure. */
  removeObjects(names: string[]): Promise<void>;
  finish(profileId: string): Promise<'deleted' | 'already_deleted'>;
};

export class RpcError extends Error {}

export type ProfileDeletionOutcome =
  | { ok: true; resumed: boolean; finished: 'deleted' | 'already_deleted'; rounds: number }
  | { ok: false; code: DeleteErrorCode; step: 'begin' | 'path' | 'storage' | 'rounds' | 'finish' };

export async function runProfileDeletion(
  deps: ProfileDeletionDependencies,
  actorId: string,
  request: DeleteProfileRequest,
): Promise<ProfileDeletionOutcome> {
  let resumed = false;
  for (let round = 1; round <= MAX_ROUNDS; round += 1) {
    // 1. authorise + pending (round 1: nothing has changed if this fails; later rounds: the
    //    profile is already pending and hidden, so a failure leaves the deletion incomplete)
    let begun: BeginResult;
    try {
      begun = await deps.begin(actorId, request);
    } catch (error) {
      if (round > 1) return { ok: false, code: 'deletion_incomplete', step: 'begin' };
      return { ok: false, code: error instanceof RpcError ? codeFromRpcError(error) : 'unknown', step: 'begin' };
    }
    if (round === 1) resumed = begun.resumed;

    // never touch an object outside the profile's own folder
    const names = begun.objectNames;
    if (!Array.isArray(names) || !names.every((name) => isObjectOfProfile(name, request.profileId))) {
      return { ok: false, code: round > 1 ? 'deletion_incomplete' : 'unknown', step: 'path' };
    }

    // 2. the files, in batches
    try {
      for (let start = 0; start < names.length; start += REMOVE_BATCH) {
        await deps.removeObjects(names.slice(start, start + REMOVE_BATCH));
      }
    } catch {
      return { ok: false, code: 'deletion_incomplete', step: 'storage' };
    }

    // 3. more names than one batch: ask again (the same request is the retry path)
    if (begun.more === true) continue;

    // 4. the profile, only once no file is left (checked again inside the RPC)
    try {
      const finished = await deps.finish(request.profileId);
      return { ok: true, resumed, finished, rounds: round };
    } catch {
      return { ok: false, code: 'deletion_incomplete', step: 'finish' };
    }
  }
  return { ok: false, code: 'deletion_incomplete', step: 'rounds' };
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
