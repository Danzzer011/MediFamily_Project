import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { Appointment } from '../models/Appointment';
import { AppError } from '../models/errors';
import {
  APPOINTMENT_NOTIFICATION_PREFIX,
  GLOBAL_APPOINTMENT_NOTIFICATION_BUDGET,
  createAppointmentReminderManager,
  formatAppointmentNotificationContent,
  normalizeReminderOffsets,
  type AppointmentNotificationPort,
  type AppointmentReminderStorage,
} from './appointmentReminders';
import type { NotificationPermission, ScheduledNotificationInfo } from './notificationService';

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
  },
}));
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  SchedulableTriggerInputTypes: { DATE: 'date' },
  AndroidImportance: { HIGH: 4 },
}));

function makeMemoryStorage(): AppointmentReminderStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async getItem(key) {
      return data.get(key) ?? null;
    },
    async setItem(key, value) {
      data.set(key, value);
    },
  };
}

function makeNotificationHarness() {
  let supported = true;
  let permission: NotificationPermission = 'granted';
  const osScheduled = new Map<string, ScheduledNotificationInfo>();
  const scheduleCalls: { identifier: string; title: string; body: string; at: Date }[] = [];
  const cancelCalls: string[][] = [];

  // Seed a medication notification that does NOT have the mf-apt: prefix to verify isolation.
  osScheduled.set('med-uuid-1234', {
    identifier: 'med-uuid-1234',
    title: 'Father: Aspirin',
    body: '08:00 · 1 tablet',
    triggerTimestampMs: Date.parse('2026-12-08T06:00:00.000Z'),
  });

  const port: AppointmentNotificationPort = {
    isSupported: () => supported,
    getPermission: async () => permission,
    requestPermission: async () => permission,
    ensureChannel: async () => undefined,
    schedule: async (identifier, title, body, at) => {
      scheduleCalls.push({ identifier, title, body, at });
      osScheduled.set(identifier, {
        identifier,
        title,
        body,
        triggerTimestampMs: at.getTime(),
      });
      return identifier;
    },
    cancel: async (ids) => {
      cancelCalls.push([...ids]);
      for (const id of ids) osScheduled.delete(id);
    },
    listByPrefix: async (prefix) =>
      Array.from(osScheduled.values()).filter((item) => item.identifier.startsWith(prefix)),
  };

  return {
    port,
    osScheduled,
    scheduleCalls,
    cancelCalls,
    setSupported: (value: boolean) => {
      supported = value;
    },
    setPermission: (value: NotificationPermission) => {
      permission = value;
    },
  };
}

function makeAppointment(overrides: Partial<Appointment> & { id: string }): Appointment {
  return {
    profileId: 'profile-1',
    version: 1,
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    doctorName: 'Dr. Hany Fawzy',
    startsAt: '2026-12-10T10:00:00.000Z',
    location: 'Maadi Clinic',
    notes: null,
    status: 'scheduled',
    ...overrides,
  };
}

const NOW_MS = Date.parse('2026-12-07T12:00:00.000Z');
const PROFILE_CAIRO = { id: 'profile-1', name: 'Father', timeZone: 'Africa/Cairo' };
const PROFILE_NY = { id: 'profile-2', name: 'Mother', timeZone: 'America/New_York' };

describe('appointmentReminders', () => {
  let storage: ReturnType<typeof makeMemoryStorage>;
  let harness: ReturnType<typeof makeNotificationHarness>;
  let nowMs: number;

  beforeEach(() => {
    storage = makeMemoryStorage();
    harness = makeNotificationHarness();
    nowMs = NOW_MS;
  });

  function makeManager() {
    return createAppointmentReminderManager({
      storage,
      notifications: harness.port,
      now: () => nowMs,
    });
  }

  it('normalizes reminder offsets and formats notification text in the profile time zone', () => {
    expect(normalizeReminderOffsets([15, 60, 15, -5, 1440])).toEqual([1440, 60, 15]);
    expect(normalizeReminderOffsets([])).toEqual([60]);

    const apt = makeAppointment({
      id: 'apt-tz',
      doctorName: 'Dr. Nadia',
      startsAt: '2026-12-10T16:30:00.000Z', // 18:30 in Africa/Cairo (UTC+2), 11:30 in America/New_York (UTC-5)
      location: 'Downtown Lab',
    });

    const cairoContent = formatAppointmentNotificationContent('Father', 'Africa/Cairo', apt, 60);
    expect(cairoContent.title).toBe('Father: Dr. Nadia');
    expect(cairoContent.body).toBe('In 1 hour · 10 Dec at 18:30 (Cairo time) · Downtown Lab');

    const nyContent = formatAppointmentNotificationContent('Mother', 'America/New_York', apt, 1440);
    expect(nyContent.title).toBe('Mother: Dr. Nadia');
    expect(nyContent.body).toBe('In 1 day · 10 Dec at 11:30 (New York time) · Downtown Lab');
  });

  it('uses mf-apt: prefix, schedules configured reminder times, and isolates medication notifications', async () => {
    const manager = makeManager();
    const apt = makeAppointment({ id: 'apt-1', startsAt: '2026-12-10T10:00:00.000Z' });

    await manager.setProfileReminderOffsets('acct-1', PROFILE_CAIRO.id, [1440, 60], PROFILE_CAIRO);
    await manager.setProfileEnabled('acct-1', PROFILE_CAIRO.id, true, PROFILE_CAIRO);
    await manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, [apt]);

    const aptIds = Array.from(harness.osScheduled.keys()).filter((id) =>
      id.startsWith(APPOINTMENT_NOTIFICATION_PREFIX),
    );
    expect(aptIds).toHaveLength(2);
    expect(aptIds.every((id) => id.startsWith('mf-apt:acct-1:profile-1:apt-1:'))).toBe(true);
    expect(harness.osScheduled.has('med-uuid-1234')).toBe(true);
    expect(storage.data.has('medifamily:reminders:acct-1:profile-1')).toBe(false);
  });

  it('prevents duplicates and avoids unnecessary rescheduling when appointments are unchanged', async () => {
    const manager = makeManager();
    const apt = makeAppointment({ id: 'apt-1' });

    await manager.setProfileEnabled('acct-1', PROFILE_CAIRO.id, true, PROFILE_CAIRO);
    await manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, [apt]);
    expect(harness.scheduleCalls).toHaveLength(1);
    expect(harness.cancelCalls).toHaveLength(0);

    // Sync identical state again: zero cancels, zero new schedules.
    await manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, [apt]);
    expect(harness.scheduleCalls).toHaveLength(1);
    expect(harness.cancelCalls).toHaveLength(0);
  });

  it('updates notifications when appointment details change and cancels on completed/cancelled/missed/deleted', async () => {
    const manager = makeManager();
    const apt1 = makeAppointment({ id: 'apt-1', doctorName: 'Dr. Ali', startsAt: '2026-12-10T10:00:00.000Z' });
    const apt2 = makeAppointment({ id: 'apt-2', doctorName: 'Dr. Sara', startsAt: '2026-12-11T10:00:00.000Z' });

    await manager.setProfileEnabled('acct-1', PROFILE_CAIRO.id, true, PROFILE_CAIRO);
    await manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, [apt1, apt2]);
    expect(harness.scheduleCalls).toHaveLength(2);

    // Change apt1 doctor and time; apt2 stays untouched.
    const apt1Edited = { ...apt1, doctorName: 'Dr. Ali Updated', startsAt: '2026-12-10T12:00:00.000Z' };
    await manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, [apt1Edited, apt2]);
    expect(harness.cancelCalls).toEqual([['mf-apt:acct-1:profile-1:apt-1:60']]);
    expect(harness.scheduleCalls).toHaveLength(3);
    expect(harness.osScheduled.get('mf-apt:acct-1:profile-1:apt-1:60')?.title).toBe('Father: Dr. Ali Updated');

    // Mark apt1 cancelled -> cancelled; mark apt2 completed -> cancelled; delete -> stays cancelled.
    await manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, [
      { ...apt1Edited, status: 'cancelled' },
      { ...apt2, status: 'completed' },
    ]);
    await manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, []);

    const remainingApt = Array.from(harness.osScheduled.keys()).filter((id) =>
      id.startsWith(APPOINTMENT_NOTIFICATION_PREFIX),
    );
    expect(remainingApt).toEqual([]);
    expect(harness.osScheduled.has('med-uuid-1234')).toBe(true);
  });

  it('cancels missed appointments as well as past trigger times', async () => {
    const manager = makeManager();
    const pastApt = makeAppointment({ id: 'apt-past', startsAt: '2026-12-07T12:30:00.000Z' }); // 60m lead is in past
    const missedApt = makeAppointment({ id: 'apt-missed', startsAt: '2026-12-10T10:00:00.000Z', status: 'missed' });

    await manager.setProfileEnabled('acct-1', PROFILE_CAIRO.id, true, PROFILE_CAIRO);
    await manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, [pastApt, missedApt]);
    expect(harness.scheduleCalls).toHaveLength(0);
  });

  it('enforces global budget of 20 appointment notifications per account across multiple profiles', async () => {
    const manager = makeManager();
    await manager.setProfileEnabled('acct-1', PROFILE_CAIRO.id, true, PROFILE_CAIRO);
    await manager.setProfileEnabled('acct-1', PROFILE_NY.id, true, PROFILE_NY);

    const p1Apts: Appointment[] = Array.from({ length: 15 }, (_, i) =>
      makeAppointment({
        id: `p1-${i + 1}`,
        profileId: PROFILE_CAIRO.id,
        startsAt: new Date(NOW_MS + (i + 1) * 24 * 60 * 60_000).toISOString(),
      }),
    );
    const p2Apts: Appointment[] = Array.from({ length: 15 }, (_, i) =>
      makeAppointment({
        id: `p2-${i + 1}`,
        profileId: PROFILE_NY.id,
        startsAt: new Date(NOW_MS + (i + 1) * 24 * 60 * 60_000 + 30 * 60_000).toISOString(),
      }),
    );

    await manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, p1Apts);
    await manager.syncProfileAppointments('acct-1', PROFILE_NY, p2Apts);

    const scheduledAptIds = Array.from(harness.osScheduled.keys()).filter((id) =>
      id.startsWith(APPOINTMENT_NOTIFICATION_PREFIX),
    );
    expect(scheduledAptIds).toHaveLength(GLOBAL_APPOINTMENT_NOTIFICATION_BUDGET);
    // Earliest 10 from profile-1 and earliest 10 from profile-2 win the 20 slots.
    expect(scheduledAptIds).toContain('mf-apt:acct-1:profile-1:p1-10:60');
    expect(scheduledAptIds).toContain('mf-apt:acct-1:profile-2:p2-10:60');
    expect(scheduledAptIds).not.toContain('mf-apt:acct-1:profile-1:p1-11:60');
    expect(scheduledAptIds).not.toContain('mf-apt:acct-1:profile-2:p2-11:60');
  });

  it('reconciles reminders after profile revocation, logout, and account switch', async () => {
    const manager = makeManager();
    const apt1 = makeAppointment({ id: 'apt-1', profileId: PROFILE_CAIRO.id });
    const apt2 = makeAppointment({ id: 'apt-2', profileId: PROFILE_NY.id, startsAt: '2026-12-11T10:00:00.000Z' });

    await manager.setProfileEnabled('acct-1', PROFILE_CAIRO.id, true, PROFILE_CAIRO);
    await manager.setProfileEnabled('acct-1', PROFILE_NY.id, true, PROFILE_NY);
    await manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, [apt1]);
    await manager.syncProfileAppointments('acct-1', PROFILE_NY, [apt2]);

    // Profile 2 is revoked -> omitted from accessible profiles during reconciliation.
    await manager.reconcileAccount('acct-1', [PROFILE_CAIRO], async () => [apt1]);
    expect(harness.osScheduled.has('mf-apt:acct-1:profile-1:apt-1:60')).toBe(true);
    expect(harness.osScheduled.has('mf-apt:acct-1:profile-2:apt-2:60')).toBe(false);
    expect((await manager.getProfileSettings('acct-1', PROFILE_NY.id)).enabled).toBe(false);

    // Transient offline error must not wipe profile-1 settings/notifications; not_found revokes.
    await manager.reconcileAccount('acct-1', [PROFILE_CAIRO], async () => {
      throw new AppError('offline');
    });
    expect(harness.osScheduled.has('mf-apt:acct-1:profile-1:apt-1:60')).toBe(true);

    // Account login tracking + logout cancels OS mf-apt: notifications while preserving user preference.
    await manager.handleAccountChange('acct-1');
    await manager.handleAccountChange(null);
    expect(harness.osScheduled.has('mf-apt:acct-1:profile-1:apt-1:60')).toBe(false);
    expect(harness.osScheduled.has('med-uuid-1234')).toBe(true);
    expect((await manager.getProfileSettings('acct-1', PROFILE_CAIRO.id)).enabled).toBe(true);

    // Re-login and switch to acct-2 clears any leftover acct-1 notifications.
    await manager.handleAccountChange('acct-1');
    await manager.reconcileAccount('acct-1', [PROFILE_CAIRO], async () => [apt1]);
    expect(harness.osScheduled.has('mf-apt:acct-1:profile-1:apt-1:60')).toBe(true);

    await manager.handleAccountChange('acct-2');
    expect(harness.osScheduled.has('mf-apt:acct-1:profile-1:apt-1:60')).toBe(false);
    expect(harness.osScheduled.has('med-uuid-1234')).toBe(true);
  });

  it('handles permission denial and unsupported Expo environments safely', async () => {
    const manager = makeManager();
    const apt = makeAppointment({ id: 'apt-1' });

    await manager.setProfileEnabled('acct-1', PROFILE_CAIRO.id, true, PROFILE_CAIRO);
    await manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, [apt]);
    expect(harness.osScheduled.has('mf-apt:acct-1:profile-1:apt-1:60')).toBe(true);

    // Permission revoked in OS settings -> cancels pending appointment reminders cleanly.
    harness.setPermission('denied');
    await manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, [apt]);
    expect(harness.osScheduled.has('mf-apt:acct-1:profile-1:apt-1:60')).toBe(false);

    // Unsupported Expo environment (web / missing module) -> no-op without throwing.
    harness.setSupported(false);
    await expect(manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, [apt])).resolves.toBeUndefined();
    await expect(manager.handleAccountChange(null)).resolves.toBeUndefined();
  });

  it('handles notification scheduling failure cleanly without corrupting tracked state', async () => {
    const failingPort: AppointmentNotificationPort = {
      ...harness.port,
      schedule: jest.fn(async () => {
        throw new Error('Native scheduler failed');
      }),
    };
    const manager = createAppointmentReminderManager({
      storage,
      notifications: failingPort,
      now: () => nowMs,
    });
    const apt = makeAppointment({ id: 'apt-1' });
    await manager.setProfileEnabled('acct-1', PROFILE_CAIRO.id, true, PROFILE_CAIRO);
    await expect(manager.syncProfileAppointments('acct-1', PROFILE_CAIRO, [apt])).rejects.toThrow(
      'Native scheduler failed',
    );
    expect(harness.osScheduled.has('mf-apt:acct-1:profile-1:apt-1:60')).toBe(false);
  });
});
