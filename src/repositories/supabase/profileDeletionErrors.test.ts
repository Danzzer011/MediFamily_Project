import { describe, expect, it } from '@jest/globals';

import { AppError } from '../../models/errors';
import { PROFILE_DELETION_INCOMPLETE_MESSAGE, toProfileDeletionError } from './profileDeletionErrors';

// what supabase-js gives for a non-2xx answer: a FunctionsHttpError with the Response as context
function httpError(status: number, body: unknown) {
  return {
    name: 'FunctionsHttpError',
    message: 'Edge Function returned a non-2xx status code',
    context: { status, json: async () => body },
  };
}

describe('toProfileDeletionError', () => {
  it('maps the function\'s error codes to the app\'s codes', async () => {
    expect((await toProfileDeletionError(httpError(409, { error: 'stale_record' }))).code).toBe('stale_record');
    expect((await toProfileDeletionError(httpError(403, { error: 'not_allowed' }))).code).toBe('not_allowed');
    expect((await toProfileDeletionError(httpError(404, { error: 'not_found' }))).code).toBe('not_found');
    expect((await toProfileDeletionError(httpError(400, { error: 'validation' }))).code).toBe('validation');
    expect((await toProfileDeletionError(httpError(401, { error: 'auth' }))).code).toBe('auth');
    expect((await toProfileDeletionError(httpError(500, { error: 'unknown' }))).code).toBe('unknown');
  });

  it('asks the user to try again when the deletion is incomplete (503), without retrying itself', async () => {
    const error = await toProfileDeletionError(httpError(503, { error: 'deletion_incomplete' }));
    expect(error.code).toBe('unknown');
    expect(error.message).toBe(PROFILE_DELETION_INCOMPLETE_MESSAGE);
    expect(error.message).toMatch(/try again/i);
  });

  it('falls back on the status when the body cannot be read', async () => {
    const unreadable = { name: 'FunctionsHttpError', context: { status: 503, json: async () => { throw new Error('bad json'); } } };
    expect((await toProfileDeletionError(unreadable)).message).toBe(PROFILE_DELETION_INCOMPLETE_MESSAGE);
    expect((await toProfileDeletionError(httpError(401, 'nope'))).code).toBe('auth');
    expect((await toProfileDeletionError(httpError(502, null))).code).toBe('unknown');
  });

  it('treats a request that never reached the function as offline', async () => {
    expect((await toProfileDeletionError({ name: 'FunctionsFetchError', context: {} })).code).toBe('offline');
  });

  it('keeps an AppError and turns anything else into unknown', async () => {
    const original = new AppError('not_allowed');
    expect(await toProfileDeletionError(original)).toBe(original);
    expect((await toProfileDeletionError({ name: 'FunctionsRelayError' })).code).toBe('unknown');
    expect((await toProfileDeletionError(null)).code).toBe('unknown');
  });
});
