import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { Appointment, AppointmentInput } from '../../models/Appointment';
import { demoAppointmentRepository as repository } from './demoAppointmentRepository';
import { setDemoCurrentAccount } from './demoDatabase';

// Only the pretend network delay is skipped; every repository rule runs for real.
jest.mock('./demoDatabase', () => ({
  ...jest.requireActual<typeof import('./demoDatabase')>('./demoDatabase'),
  demoRequest: () => Promise.resolve(),
}));

const PROFILE = 'demo-profile-father'; // created by the demo account Daniel
const input: AppointmentInput = {
  doctorName: 'Dr. Test',
  startsAt: '2026-12-10T08:00:00.000Z',
  location: null,
  notes: null,
  status: 'scheduled',
};
const changed: AppointmentInput = { ...input, doctorName: 'Dr. Changed', status: 'completed' };

async function find(id: string): Promise<Appointment | undefined> {
  return (await repository.list(PROFILE)).find((a) => a.id === id);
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

describe('demoAppointmentRepository versioning', () => {
  it('creates new appointments at version 1', async () => {
    const created = await repository.create(PROFILE, input);
    expect(created.version).toBe(1);
    expect(created.updatedAt).toBe(created.createdAt);
  });

  it('updates with the current version, adds 1 to it and refreshes updatedAt', async () => {
    const created = await repository.create(PROFILE, input);
    jest.setSystemTime(new Date('2026-12-01T10:00:00.000Z'));
    const updated = await repository.update(PROFILE, created.id, 1, changed);
    expect(updated).toMatchObject({ doctorName: 'Dr. Changed', status: 'completed', version: 2 });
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

  it('refuses a delete with an outdated version and keeps the appointment', async () => {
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

  it('reports an appointment deleted by someone else as stale', async () => {
    const created = await repository.create(PROFILE, input);
    await repository.remove(PROFILE, created.id, 1);
    await expect(repository.update(PROFILE, created.id, 1, changed)).rejects.toMatchObject({ code: 'stale_record' });
    await expect(repository.remove(PROFILE, created.id, 1)).rejects.toMatchObject({ code: 'stale_record' });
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
