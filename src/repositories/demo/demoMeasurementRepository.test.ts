import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { Measurement, MeasurementInput } from '../../models/Measurement';
import { setDemoCurrentAccount } from './demoDatabase';
import { demoMeasurementRepository as repository } from './demoMeasurementRepository';

// Only the pretend network delay is skipped; every repository rule runs for real.
jest.mock('./demoDatabase', () => ({
  ...jest.requireActual<typeof import('./demoDatabase')>('./demoDatabase'),
  demoRequest: () => Promise.resolve(),
}));

const PROFILE = 'demo-profile-father'; // created by the demo account Daniel
const input: MeasurementInput = {
  type: 'blood pressure',
  measuredAt: '2026-12-01T06:00:00.000Z',
  value: 120,
  diastolic: 80,
  unit: 'mmHg',
};
const changed: MeasurementInput = { type: 'weight', measuredAt: '2026-12-01T06:30:00.000Z', value: 81.5, diastolic: null, unit: 'kg' };

async function find(id: string): Promise<Measurement | undefined> {
  return (await repository.list(PROFILE)).find((m) => m.id === id);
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

describe('demoMeasurementRepository versioning', () => {
  it('creates new readings at version 1', async () => {
    const created = await repository.create(PROFILE, input);
    expect(created.version).toBe(1);
    expect(created.updatedAt).toBe(created.createdAt);
  });

  it('updates with the current version, adds 1 to it and refreshes updatedAt', async () => {
    const created = await repository.create(PROFILE, input);
    jest.setSystemTime(new Date('2026-12-01T10:00:00.000Z'));
    const updated = await repository.update(PROFILE, created.id, 1, changed);
    expect(updated).toMatchObject({ type: 'weight', value: 81.5, diastolic: null, unit: 'kg', version: 2 });
    expect(updated.updatedAt).toBe('2026-12-01T10:00:00.000Z');
    expect(updated.createdAt).toBe(created.createdAt);
    expect(await find(created.id)).toEqual(updated);
  });

  it('keeps counting up on every successful update', async () => {
    const created = await repository.create(PROFILE, input);
    await repository.update(PROFILE, created.id, 1, changed);
    const third = await repository.update(PROFILE, created.id, 2, input);
    expect(third.version).toBe(3);
  });

  it('refuses an update with an outdated version and changes nothing', async () => {
    const created = await repository.create(PROFILE, input);
    const current = await repository.update(PROFILE, created.id, 1, changed); // someone else saved first
    await expect(repository.update(PROFILE, created.id, 1, input)).rejects.toMatchObject({ code: 'stale_record' });
    expect(await find(created.id)).toEqual(current);
  });

  it('deletes with the current version', async () => {
    const created = await repository.create(PROFILE, input);
    await repository.remove(PROFILE, created.id, 1);
    expect(await find(created.id)).toBeUndefined();
  });

  it('refuses a delete with an outdated version and keeps the reading', async () => {
    const created = await repository.create(PROFILE, input);
    const current = await repository.update(PROFILE, created.id, 1, changed);
    await expect(repository.remove(PROFILE, created.id, 1)).rejects.toMatchObject({ code: 'stale_record' });
    expect(await find(created.id)).toEqual(current);
  });

  it.each([0, -1, 1.5, Number.NaN, 2])('refuses version %p and changes nothing', async (badVersion) => {
    const created = await repository.create(PROFILE, input);
    await expect(repository.update(PROFILE, created.id, badVersion, changed)).rejects.toMatchObject({ code: 'stale_record' });
    await expect(repository.remove(PROFILE, created.id, badVersion)).rejects.toMatchObject({ code: 'stale_record' });
    expect(await find(created.id)).toEqual(created);
  });

  it('reports a reading deleted by someone else as stale', async () => {
    const created = await repository.create(PROFILE, input);
    await repository.remove(PROFILE, created.id, 1);
    await expect(repository.update(PROFILE, created.id, 1, changed)).rejects.toMatchObject({ code: 'stale_record' });
    await expect(repository.remove(PROFILE, created.id, 1)).rejects.toMatchObject({ code: 'stale_record' });
  });

  it('updates to valid decimal weight and glucose readings', async () => {
    const created = await repository.create(PROFILE, input);
    const glucose = await repository.update(PROFILE, created.id, 1, { type: 'blood glucose', measuredAt: input.measuredAt, value: 6.1, diastolic: null, unit: 'mmol/L' });
    expect(glucose).toMatchObject({ value: 6.1, version: 2 });
  });

  it('still checks access before the version', async () => {
    const created = await repository.create(PROFILE, input);
    setDemoCurrentAccount('demo-account-mazen'); // no access to this profile
    await expect(repository.update(PROFILE, created.id, 1, changed)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(repository.remove(PROFILE, created.id, 1)).rejects.toMatchObject({ code: 'not_allowed' });
    setDemoCurrentAccount('demo-account-daniel');
    expect(await find(created.id)).toEqual(created);
  });
});

describe('demoMeasurementRepository validation', () => {
  const invalidPressure: [string, Partial<MeasurementInput>][] = [
    ['a decimal top number', { value: 120.5 }],
    ['a decimal bottom number', { diastolic: 80.5 }],
    ['zero', { value: 0 }],
    ['a negative number', { diastolic: -80 }],
    ['NaN', { value: Number.NaN }],
    ['Infinity', { diastolic: Number.POSITIVE_INFINITY }],
    ['a missing bottom number', { diastolic: null }],
  ];

  it.each(invalidPressure)('creates nothing for blood pressure with %s', async (_label, change) => {
    const before = await repository.list(PROFILE);
    await expect(repository.create(PROFILE, { ...input, ...change })).rejects.toMatchObject({ code: 'validation' });
    expect(await repository.list(PROFILE)).toEqual(before);
  });

  it.each(invalidPressure)('changes nothing when updating blood pressure to %s', async (_label, change) => {
    const created = await repository.create(PROFILE, input);
    await expect(repository.update(PROFILE, created.id, 1, { ...input, ...change })).rejects.toMatchObject({ code: 'validation' });
    expect(await find(created.id)).toEqual(created); // same values, still version 1
  });

  it('saves whole-number blood pressure and decimal glucose and weight', async () => {
    await expect(repository.create(PROFILE, { ...input, value: 135, diastolic: 88 })).resolves.toMatchObject({ value: 135, diastolic: 88 });
    await expect(repository.create(PROFILE, { type: 'blood glucose', measuredAt: input.measuredAt, value: 6.1, diastolic: null, unit: 'mmol/L' })).resolves.toMatchObject({ value: 6.1 });
    await expect(repository.create(PROFILE, { type: 'weight', measuredAt: input.measuredAt, value: 82.4, diastolic: null, unit: 'kg' })).resolves.toMatchObject({ value: 82.4 });
  });

  it('creates nothing for a zero or non-finite weight', async () => {
    const before = await repository.list(PROFILE);
    for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(repository.create(PROFILE, { type: 'weight', measuredAt: input.measuredAt, value, diastolic: null, unit: 'kg' })).rejects.toMatchObject({ code: 'validation' });
    }
    expect(await repository.list(PROFILE)).toEqual(before);
  });
});
