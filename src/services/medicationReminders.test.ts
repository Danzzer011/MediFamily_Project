/**
 * Reconciliation tests for the medication reminder service.
 * Only the external boundaries are mocked: the phone's notification API (expo-notifications)
 * and on-device storage (AsyncStorage). The planning and reconciliation rules run for real.
 * These tests do NOT prove that a phone actually shows the notification; that needs a device.
 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import type { Medication } from '../models/Medication';
import {
  cancelAccountReminders,
  clearProfileReminders,
  ReminderSyncError,
  setProfileRemindersEnabled,
  syncAccountReminders,
  syncProfileReminders,
} from './medicationReminders';
import { loadReminderPreferences } from './reminderPreferences';

jest.mock('@react-native-async-storage/async-storage', () =>
  // the library's own Jest mock; jest.mock factories cannot use `import`
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// A tiny in-memory stand-in for the phone's scheduled-notification list.
const mockPhone = {
  scheduled: new Map<string, unknown>(),
  permission: 'granted' as 'granted' | 'denied',
  failNext: 0,
};

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => null),
  AndroidImportance: { HIGH: 4 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  getPermissionsAsync: jest.fn(async () => ({ status: mockPhone.permission })),
  requestPermissionsAsync: jest.fn(async () => ({ status: mockPhone.permission })),
  scheduleNotificationAsync: jest.fn(async (request: { identifier: string }) => {
    if (mockPhone.failNext > 0) {
      mockPhone.failNext -= 1;
      throw new Error('simulated scheduling failure');
    }
    mockPhone.scheduled.set(request.identifier, request); // same identifier replaces, like the real API
    return request.identifier;
  }),
  getAllScheduledNotificationsAsync: jest.fn(async () =>
    [...mockPhone.scheduled.keys()].map((identifier) => ({ identifier })),
  ),
  cancelScheduledNotificationAsync: jest.fn(async (identifier: string) => {
    mockPhone.scheduled.delete(identifier);
  }),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const AsyncStorage = require('@react-native-async-storage/async-storage');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Notifications = require('expo-notifications');

const NOW = new Date('2026-11-02T00:00:00Z');

function medication(id: string, overrides: Partial<Medication> = {}): Medication {
  return {
    id,
    version: 1,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    profileId: 'prof-1',
    name: `Synthetic ${id}`,
    dosageInstructions: '1 tablet',
    reminderTimes: ['08:00', '20:00'],
    treatmentStart: '2026-11-01',
    treatmentEnd: null,
    remainingQuantity: 10,
    stockUnit: 'tablets',
    refillThreshold: 5,
    ...overrides,
  };
}

function sync(medications: Medication[], profileId = 'prof-1', accountId = 'acc-1') {
  return syncProfileReminders({ accountId, profileId, profileName: 'Test Person', timeZone: 'Asia/Tokyo', medications, now: NOW });
}

const pendingFor = (prefix: string) => [...mockPhone.scheduled.keys()].filter((id) => id.startsWith(prefix));

beforeEach(async () => {
  mockPhone.scheduled.clear();
  mockPhone.permission = 'granted';
  mockPhone.failNext = 0;
  jest.clearAllMocks();
  await AsyncStorage.clear();
});

describe('FR03 reminder reconciliation on the phone', () => {
  test('nothing is scheduled until this account turns reminders on for the profile', async () => {
    const result = await sync([medication('a')]);
    expect(result.status).toBe('disabled');
    expect(mockPhone.scheduled.size).toBe(0);
  });

  test('refreshing or reopening does not create duplicate reminders', async () => {
    await setProfileRemindersEnabled('acc-1', 'prof-1', true);
    const first = await sync([medication('a')]);
    const countAfterFirst = mockPhone.scheduled.size;
    const second = await sync([medication('a')]);

    expect(first.status).toBe('scheduled');
    expect(first.scheduled).toBe(countAfterFirst);
    expect(countAfterFirst).toBeGreaterThan(0);
    expect(second).toEqual({ status: 'scheduled', scheduled: 0, cancelled: 0, pending: countAfterFirst, limited: false });
    expect(mockPhone.scheduled.size).toBe(countAfterFirst);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(countAfterFirst);
  });

  test('deleting a medication cancels only that medication’s reminders', async () => {
    await setProfileRemindersEnabled('acc-1', 'prof-1', true);
    await sync([medication('a'), medication('b')]);
    expect(pendingFor('mf-med:acc-1:prof-1:b:').length).toBeGreaterThan(0);

    await sync([medication('a')]); // b was deleted
    expect(pendingFor('mf-med:acc-1:prof-1:b:')).toEqual([]);
    expect(pendingFor('mf-med:acc-1:prof-1:a:').length).toBeGreaterThan(0);
  });

  test('turning reminders off cancels this profile’s reminders and leaves other modules and profiles alone', async () => {
    await setProfileRemindersEnabled('acc-1', 'prof-1', true);
    await setProfileRemindersEnabled('acc-1', 'prof-2', true);
    await sync([medication('a')]);
    await sync([medication('z', { profileId: 'prof-2' })], 'prof-2');
    mockPhone.scheduled.set('mf-apt:acc-1:prof-1:appt-1', {}); // another module's reminder

    await setProfileRemindersEnabled('acc-1', 'prof-1', false);
    const result = await sync([medication('a')]);

    expect(result.status).toBe('disabled');
    expect(pendingFor('mf-med:acc-1:prof-1:')).toEqual([]);
    expect(pendingFor('mf-med:acc-1:prof-2:').length).toBeGreaterThan(0);
    expect(mockPhone.scheduled.has('mf-apt:acc-1:prof-1:appt-1')).toBe(true);
  });

  test('an ended treatment loses its pending reminders on the next reconciliation', async () => {
    await setProfileRemindersEnabled('acc-1', 'prof-1', true);
    await sync([medication('a')]);
    await sync([medication('a', { treatmentEnd: '2026-11-01' })]); // edited to end yesterday (Tokyo time)
    expect(pendingFor('mf-med:acc-1:prof-1:a:')).toEqual([]);
  });

  test('when notification permission is withdrawn, pending reminders are cancelled and the status says so', async () => {
    await setProfileRemindersEnabled('acc-1', 'prof-1', true);
    await sync([medication('a')]);
    mockPhone.permission = 'denied';
    const result = await sync([medication('a')]);
    expect(result.status).toBe('permission_denied');
    expect(pendingFor('mf-med:acc-1:prof-1:')).toEqual([]);
  });

  test('a scheduling failure is reported, the rest are kept, and a retry fills the gap', async () => {
    await setProfileRemindersEnabled('acc-1', 'prof-1', true);
    mockPhone.failNext = 1;
    await expect(sync([medication('a')])).rejects.toBeInstanceOf(ReminderSyncError);
    const afterFailure = mockPhone.scheduled.size;

    const retry = await sync([medication('a')]);
    expect(retry.scheduled).toBe(1);
    expect(mockPhone.scheduled.size).toBe(afterFailure + 1);
  });

  test('losing access clears the profile’s reminders and turns them off on this phone', async () => {
    await setProfileRemindersEnabled('acc-1', 'prof-1', true);
    await sync([medication('a')]);
    await clearProfileReminders('acc-1', 'prof-1');
    expect(pendingFor('mf-med:acc-1:prof-1:')).toEqual([]);
    expect(await loadReminderPreferences('acc-1', 'prof-1')).toEqual({ enabled: false, scheduledIds: {} });
  });

  test('signing out cancels that account’s reminders but keeps its on/off choice, and leaves other accounts alone', async () => {
    await setProfileRemindersEnabled('acc-1', 'prof-1', true);
    await setProfileRemindersEnabled('acc-2', 'prof-1', true);
    await sync([medication('a')]);
    await sync([medication('a')], 'prof-1', 'acc-2');

    mockPhone.scheduled.set('mf-apt:acc-1:prof-1:appt-7', {}); // appointment reminder of the same account
    await cancelAccountReminders('acc-1');
    expect(pendingFor('mf-med:acc-1:')).toEqual([]);
    expect(pendingFor('mf-med:acc-2:').length).toBeGreaterThan(0);
    expect((await loadReminderPreferences('acc-1', 'prof-1')).enabled).toBe(true);
    expect(mockPhone.scheduled.has('mf-apt:acc-1:prof-1:appt-7')).toBe(true);
  });
});

// What the phone would show for a pending notification.
type MockRequest = { content: { title: string; body: string } };
const shownTexts = (prefix: string) =>
  pendingFor(prefix).map((id) => (mockPhone.scheduled.get(id) as MockRequest).content);

describe('FR03 regression: pending notifications are updated when their text changes', () => {
  async function scheduleThenChange(change: (meds: Medication[]) => { medications: Medication[]; profileName?: string }) {
    await setProfileRemindersEnabled('acc-1', 'prof-1', true);
    const original = [medication('a', { name: 'Synthetic Med A', dosageInstructions: '1 tablet' })];
    await sync(original);
    const countBefore = pendingFor('mf-med:acc-1:prof-1:').length;
    const { medications, profileName } = change(original);
    await syncProfileReminders({
      accountId: 'acc-1',
      profileId: 'prof-1',
      profileName: profileName ?? 'Test Person',
      timeZone: 'Asia/Tokyo',
      medications,
      now: NOW,
    });
    return { countBefore, texts: shownTexts('mf-med:acc-1:prof-1:') };
  }

  test('renaming the medication updates every pending notification, without duplicates', async () => {
    const { countBefore, texts } = await scheduleThenChange((meds) => ({ medications: [{ ...meds[0], name: 'Synthetic Med A XR' }] }));
    expect(texts).toHaveLength(countBefore);
    expect(texts.every((t) => t.title === 'Test Person: Synthetic Med A XR')).toBe(true);
  });

  test('changing the dosage instructions updates the notification body', async () => {
    const { countBefore, texts } = await scheduleThenChange((meds) => ({ medications: [{ ...meds[0], dosageInstructions: '2 tablets' }] }));
    expect(texts).toHaveLength(countBefore);
    expect(texts.every((t) => t.body.endsWith('· 2 tablets'))).toBe(true);
  });

  test('renaming the profile updates the person named in the notification', async () => {
    const { countBefore, texts } = await scheduleThenChange((meds) => ({ medications: meds, profileName: 'Renamed Person' }));
    expect(texts).toHaveLength(countBefore);
    expect(texts.every((t) => t.title.startsWith('Renamed Person: '))).toBe(true);
  });

  test('an unchanged medication is not rescheduled', async () => {
    await setProfileRemindersEnabled('acc-1', 'prof-1', true);
    await sync([medication('a')]);
    const calls = Notifications.scheduleNotificationAsync.mock.calls.length;
    const again = await sync([medication('a')]);
    expect(again.scheduled).toBe(0);
    expect(Notifications.scheduleNotificationAsync.mock.calls.length).toBe(calls);
  });
});

describe('FR03 account-wide budget: at most 40 pending medication reminders', () => {
  const busy = (id: string, profileId: string) =>
    medication(id, { profileId, reminderTimes: ['06:00', '10:00', '14:00', '18:00', '22:00'] });
  const profile = (profileId: string, medications: Medication[]) => ({
    profileId,
    profileName: `Person ${profileId}`,
    timeZone: 'Asia/Tokyo',
    medications,
  });

  async function enable(...profileIds: string[]) {
    for (const id of profileIds) await setProfileRemindersEnabled('acc-1', id, true);
  }

  test('one busy profile is capped at 40', async () => {
    await enable('prof-1');
    const result = await sync([busy('a', 'prof-1'), busy('b', 'prof-1')]);
    expect(pendingFor('mf-med:acc-1:')).toHaveLength(40);
    expect(result.limited).toBe(true);
  });

  test('several profiles share 40 soonest-first, and appointment reminders are neither counted nor touched', async () => {
    for (let i = 0; i < 20; i += 1) mockPhone.scheduled.set(`mf-apt:acc-1:prof-1:appt-${i}`, {});
    await enable('prof-1', 'prof-2', 'prof-3');
    const results = await syncAccountReminders({
      accountId: 'acc-1',
      profiles: [
        profile('prof-1', [busy('a', 'prof-1')]),
        profile('prof-2', [busy('b', 'prof-2')]),
        profile('prof-3', [busy('c', 'prof-3')]),
      ],
      now: NOW,
    });
    expect(pendingFor('mf-med:acc-1:')).toHaveLength(40);
    expect(pendingFor('mf-apt:')).toHaveLength(20);
    for (const id of ['prof-1', 'prof-2', 'prof-3']) {
      expect(pendingFor(`mf-med:acc-1:${id}:`).length).toBeGreaterThan(0);
      expect(results.get(id)?.status).toBe('scheduled');
    }
  });

  test('a profile synced on its own only uses what is left; the account sync then rebalances', async () => {
    await enable('prof-1', 'prof-2');
    await sync([busy('a', 'prof-1'), busy('b', 'prof-1')], 'prof-1'); // takes all 40
    const starved = await sync([busy('c', 'prof-2')], 'prof-2');
    expect(starved).toMatchObject({ pending: 0, limited: true });
    expect(pendingFor('mf-med:acc-1:')).toHaveLength(40);

    await syncAccountReminders({
      accountId: 'acc-1',
      profiles: [profile('prof-1', [busy('a', 'prof-1'), busy('b', 'prof-1')]), profile('prof-2', [busy('c', 'prof-2')])],
      now: NOW,
    });
    expect(pendingFor('mf-med:acc-1:')).toHaveLength(40);
    expect(pendingFor('mf-med:acc-1:prof-2:').length).toBeGreaterThan(0);
  });

  test('another account’s reminders do not use this account’s budget', async () => {
    mockPhone.scheduled.set('mf-med:acc-2:prof-9:med-z:dose:k', {});
    await enable('prof-1');
    await sync([busy('a', 'prof-1'), busy('b', 'prof-1')]);
    expect(pendingFor('mf-med:acc-1:')).toHaveLength(40);
    expect(mockPhone.scheduled.has('mf-med:acc-2:prof-9:med-z:dose:k')).toBe(true);
  });
});
