import { describe, expect, it } from '@jest/globals';

import { AppError } from '../../models/errors';
import { toSupabaseAppError, unwrap } from './supabaseErrors';

describe('toSupabaseAppError', () => {
  it('reads the codes raised by our database functions', () => {
    expect(toSupabaseAppError({ message: 'stale_record' }).code).toBe('stale_record');
    expect(toSupabaseAppError({ message: 'not_allowed' }).code).toBe('not_allowed');
    expect(toSupabaseAppError({ message: 'not_found' }).code).toBe('not_found');
  });

  it('shows the database message for validation errors', () => {
    const error = toSupabaseAppError({ message: 'validation:This person already has a pending invitation.' });
    expect(error.code).toBe('validation');
    expect(error.message).toBe('This person already has a pending invitation.');
  });

  it('treats network failures as offline and row-level security refusals as not allowed', () => {
    expect(toSupabaseAppError({ message: 'TypeError: Network request failed' }).code).toBe('offline');
    expect(toSupabaseAppError({ message: 'Failed to fetch' }).code).toBe('offline');
    expect(toSupabaseAppError({ code: '42501', message: 'new row violates row-level security policy' }).code).toBe('not_allowed');
  });

  it('treats a missing linked record (foreign key) as not found', () => {
    const error = toSupabaseAppError({ code: '23503', message: 'insert or update on table "appointments" violates foreign key constraint' });
    expect(error.code).toBe('not_found');
  });

  it('treats unreadable input as a validation error', () => {
    for (const code of ['22P02', '22007', '22008', '22003', '22001', '22023']) {
      expect(toSupabaseAppError({ code, message: 'invalid input' }).code).toBe('validation');
    }
  });

  it('asks the user to log in again when the session has expired', () => {
    const cases = [
      { code: 'PGRST303', message: 'JWT expired' },
      { code: 'PGRST301', message: 'JWT expired' },
      { code: 'session_expired', message: 'Session expired' },
      { code: 'refresh_token_not_found', message: 'Invalid Refresh Token: Refresh Token Not Found' },
      { name: 'AuthSessionMissingError', message: 'Auth session missing!' },
      { message: 'JWT expired' },
    ];
    for (const error of cases) {
      const mapped = toSupabaseAppError(error);
      expect(mapped.code).toBe('auth');
      expect(mapped.message).toBe('Your session has ended. Please log in again.');
    }
  });

  it('falls back to unknown and keeps existing AppErrors', () => {
    expect(toSupabaseAppError({ message: 'something odd' }).code).toBe('unknown');
    const original = new AppError('auth', 'Incorrect email or password.');
    expect(toSupabaseAppError(original)).toBe(original);
  });
});

describe('unwrap', () => {
  it('returns the data, or throws an AppError for an error result', () => {
    expect(unwrap({ data: [1, 2], error: null })).toEqual([1, 2]);
    expect(() => unwrap({ data: null, error: { message: 'stale_record' } })).toThrow(AppError);
  });
});
