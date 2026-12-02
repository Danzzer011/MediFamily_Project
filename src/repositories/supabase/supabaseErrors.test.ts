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
