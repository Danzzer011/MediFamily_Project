import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { Appointment } from '../models/Appointment';
import {
  buildCalendarEventPayload,
  createCalendarExporter,
  selectWritableCalendar,
  type CalendarEventPayload,
  type CalendarExportStorage,
  type CalendarPermissionState,
  type NativeCalendarPort,
} from './calendarExportService';

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
  },
}));

function makeMemoryStorage(): CalendarExportStorage {
  const data = new Map<string, string>();
  return {
    async getItem(key) {
      return data.get(key) ?? null;
    },
    async setItem(key, value) {
      data.set(key, value);
    },
  };
}

function makeScheduledAppointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: 'apt-1',
    profileId: 'profile-1',
    version: 1,
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    doctorName: 'Dr. Hany Fawzy',
    startsAt: '2026-12-10T16:30:00.000Z',
    location: 'Al Salam Hospital',
    notes: 'Bring last ECG.',
    status: 'scheduled',
    ...overrides,
  };
}

describe('calendarExportService', () => {
  let storage: CalendarExportStorage;
  let supported: boolean;
  let permission: CalendarPermissionState;
  let requestResult: CalendarPermissionState;
  let createdPayloads: CalendarEventPayload[];
  let createEventImpl: (payload: CalendarEventPayload) => Promise<string>;

  beforeEach(() => {
    storage = makeMemoryStorage();
    supported = true;
    permission = 'granted';
    requestResult = 'granted';
    createdPayloads = [];
    createEventImpl = async (payload) => {
      createdPayloads.push(payload);
      return `event-${createdPayloads.length}`;
    };
  });

  function makeExporter() {
    const calendar: NativeCalendarPort = {
      isSupported: () => supported,
      getPermission: async () => permission,
      requestPermission: async () => requestResult,
      createEvent: (payload) => createEventImpl(payload),
    };
    return createCalendarExporter({ storage, calendar });
  }

  it('omits sensitive medical notes by default and includes them only with explicit consent', () => {
    const apt = makeScheduledAppointment();
    const defaultPayload = buildCalendarEventPayload(apt, 'Father', 'Africa/Cairo');
    expect(defaultPayload).toEqual({
      title: 'Father: Dr. Hany Fawzy',
      startDate: new Date('2026-12-10T16:30:00.000Z'),
      endDate: new Date('2026-12-10T17:00:00.000Z'),
      timeZone: 'Africa/Cairo',
      endTimeZone: 'Africa/Cairo',
      location: 'Al Salam Hospital',
      notes:
        'One-time export from MediFamily. Later changes or deletions in MediFamily do not sync to your calendar.',
      allDay: false,
    });
    expect(defaultPayload.notes).not.toContain('Bring last ECG.');

    const consentedPayload = buildCalendarEventPayload(apt, 'Father', 'Africa/Cairo', { includeNotes: true });
    expect(consentedPayload.notes).toBe(
      'Bring last ECG.\n\nOne-time export from MediFamily. Later changes or deletions in MediFamily do not sync to your calendar.',
    );

    const fallbackPayload = buildCalendarEventPayload(
      makeScheduledAppointment({ location: null, notes: null }),
      'Father',
      'Invalid/Zone',
    );
    expect(fallbackPayload.timeZone).toBe('UTC');
    expect(fallbackPayload.location).toBeUndefined();
  });

  it('exports once and prevents unintended duplicate exports for the same account', async () => {
    const exporter = makeExporter();
    const apt = makeScheduledAppointment();

    const first = await exporter.exportAppointment('acct-1', 'Father', 'Africa/Cairo', apt);
    expect(first).toMatchObject({ status: 'exported', appointmentId: 'apt-1', eventId: 'event-1' });
    expect(createdPayloads).toHaveLength(1);

    const second = await exporter.exportAppointment('acct-1', 'Father', 'Africa/Cairo', apt);
    expect(second).toMatchObject({ status: 'already_exported', appointmentId: 'apt-1' });
    expect(createdPayloads).toHaveLength(1);

    // Separate account on the same device can still export once.
    const otherAccount = await exporter.exportAppointment('acct-2', 'Father', 'Africa/Cairo', apt);
    expect(otherAccount).toMatchObject({ status: 'exported', appointmentId: 'apt-1', eventId: 'event-2' });
    expect(createdPayloads).toHaveLength(2);
  });

  it('prevents concurrent duplicate exports on double-tap', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    createEventImpl = async (payload) => {
      await gate;
      createdPayloads.push(payload);
      return 'event-concurrent';
    };

    const exporter = makeExporter();
    const apt = makeScheduledAppointment();
    const p1 = exporter.exportAppointment('acct-1', 'Father', 'Africa/Cairo', apt);
    const p2 = exporter.exportAppointment('acct-1', 'Father', 'Africa/Cairo', apt);
    release();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect([r1.status, r2.status].sort()).toEqual(['error', 'exported']);
    expect(createdPayloads).toHaveLength(1);
  });

  it('rejects non-scheduled appointments without touching calendar permissions', async () => {
    const getPermission = jest.fn(async () => 'granted' as CalendarPermissionState);
    const exporter = createCalendarExporter({
      storage,
      calendar: {
        isSupported: () => true,
        getPermission,
        requestPermission: async () => 'granted',
        createEvent: async () => 'x',
      },
    });

    for (const status of ['completed', 'cancelled', 'missed'] as const) {
      const outcome = await exporter.exportAppointment(
        'acct-1',
        'Father',
        'Africa/Cairo',
        makeScheduledAppointment({ status }),
      );
      expect(outcome).toMatchObject({ status: 'error', code: 'not_scheduled' });
    }
    expect(getPermission).not.toHaveBeenCalled();
  });

  it('handles permission prompt cancellation, permission denial, and native dialog cancellation', async () => {
    const exporter = makeExporter();
    const apt = makeScheduledAppointment();

    permission = 'undetermined';
    requestResult = 'undetermined';
    expect(await exporter.exportAppointment('acct-1', 'Father', 'Africa/Cairo', apt)).toMatchObject({
      status: 'cancelled',
    });

    requestResult = 'denied';
    expect(await exporter.exportAppointment('acct-1', 'Father', 'Africa/Cairo', apt)).toMatchObject({
      status: 'error',
      code: 'permission_denied',
    });

    permission = 'granted';
    createEventImpl = async () => {
      throw new Error('User cancelled calendar operation');
    };
    expect(await exporter.exportAppointment('acct-1', 'Father', 'Africa/Cairo', apt)).toMatchObject({
      status: 'cancelled',
    });
    expect((await exporter.getExportedAppointmentIds('acct-1')).size).toBe(0);
  });

  it('handles unsupported environments (web/Expo Go) and missing writable calendars safely', async () => {
    const exporter = makeExporter();
    const apt = makeScheduledAppointment();

    supported = false;
    expect(await exporter.exportAppointment('acct-1', 'Father', 'Africa/Cairo', apt)).toMatchObject({
      status: 'error',
      code: 'unsupported',
    });

    supported = true;
    createEventImpl = async () => {
      const err = new Error('Calendar@next functionality is not available in Expo Go');
      err.name = 'UnavailabilityError';
      throw err;
    };
    expect(await exporter.exportAppointment('acct-1', 'Father', 'Africa/Cairo', apt)).toMatchObject({
      status: 'error',
      code: 'unsupported',
    });
  });

  it('selects the best writable calendar on device', () => {
    expect(
      selectWritableCalendar([
        { id: 'ro', allowsModifications: false, isPrimary: true },
        { id: 'secondary', allowsModifications: true, isPrimary: false, isVisible: true, accessLevel: 'editor' },
        { id: 'primary', allowsModifications: true, isPrimary: true, isVisible: true, accessLevel: 'owner' },
      ])?.id,
    ).toBe('primary');

    expect(
      selectWritableCalendar([
        { id: 'unsynced', allowsModifications: true, isSynced: false, isPrimary: true },
        { id: 'ro', allowsModifications: false },
      ]),
    ).toBeNull();
  });
});

describe('expo-calendar native adapter wiring', () => {
  type CalendarExportModule = typeof import('./calendarExportService');

  beforeEach(() => {
    jest.resetModules();
  });

  it('uses Next API on Android primary calendar and preserves timeZone', async () => {
    const store = new Map<string, string>();
    const createEvent = jest.fn(async () => ({ id: 'android-evt-1' }));

    jest.doMock('react-native', () => ({ Platform: { OS: 'android' } }));
    jest.doMock('@react-native-async-storage/async-storage', () => ({
      __esModule: true,
      default: {
        getItem: async (k: string) => store.get(k) ?? null,
        setItem: async (k: string, v: string) => {
          store.set(k, v);
        },
      },
    }));
    jest.doMock('expo-calendar', () => ({
      EntityTypes: { EVENT: 'event' },
      getCalendarPermissions: jest.fn(async () => ({ granted: false, status: 'undetermined' })),
      requestCalendarPermissions: jest.fn(async () => ({ granted: true, status: 'granted' })),
      getCalendars: jest.fn(async () => [
        { id: 'cal-secondary', allowsModifications: true, isPrimary: false, isVisible: true, createEvent: jest.fn() },
        { id: 'cal-primary', allowsModifications: true, isPrimary: true, isVisible: true, createEvent },
      ]),
    }));
    jest.doMock('expo-calendar/legacy', () => ({}));

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('./calendarExportService') as CalendarExportModule;
    const outcome = await mod.exportAppointmentToCalendar(
      'acct-1',
      'Father',
      'Africa/Cairo',
      makeScheduledAppointment(),
    );
    expect(outcome).toMatchObject({ status: 'exported', eventId: 'android-evt-1' });
    expect(createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Father: Dr. Hany Fawzy',
        timeZone: 'Africa/Cairo',
        endTimeZone: 'Africa/Cairo',
      }),
    );
  });

  it('falls back to expo-calendar/legacy when Calendar@next is unavailable in Expo Go', async () => {
    const store = new Map<string, string>();
    const expoGoErr = new Error('Calendar@next functionality is not available in Expo Go');
    const createEventAsync = jest.fn(async () => 'legacy-evt-1');

    jest.doMock('react-native', () => ({ Platform: { OS: 'ios' } }));
    jest.doMock('@react-native-async-storage/async-storage', () => ({
      __esModule: true,
      default: {
        getItem: async (k: string) => store.get(k) ?? null,
        setItem: async (k: string, v: string) => {
          store.set(k, v);
        },
      },
    }));
    jest.doMock('expo-calendar', () => ({
      EntityTypes: { EVENT: 'event' },
      getCalendarPermissions: jest.fn(async () => {
        throw expoGoErr;
      }),
      requestCalendarPermissions: jest.fn(async () => {
        throw expoGoErr;
      }),
      getDefaultCalendarSync: jest.fn(() => {
        throw expoGoErr;
      }),
    }));
    jest.doMock('expo-calendar/legacy', () => ({
      isAvailableAsync: jest.fn(async () => true),
      getCalendarPermissionsAsync: jest.fn(async () => ({ granted: false, status: 'undetermined' })),
      requestCalendarPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
      getDefaultCalendarAsync: jest.fn(async () => ({ id: 'ios-default', allowsModifications: true })),
      createEventAsync,
    }));

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('./calendarExportService') as CalendarExportModule;
    const outcome = await mod.exportAppointmentToCalendar(
      'acct-1',
      'Father',
      'Europe/London',
      makeScheduledAppointment(),
    );
    expect(outcome).toMatchObject({ status: 'exported', eventId: 'legacy-evt-1' });
    expect(createEventAsync).toHaveBeenCalledWith(
      'ios-default',
      expect.objectContaining({
        title: 'Father: Dr. Hany Fawzy',
        timeZone: 'Europe/London',
      }),
    );
  });

  it('reports unsupported on web without calling native calendar methods', async () => {
    jest.doMock('react-native', () => ({ Platform: { OS: 'web' } }));
    jest.doMock('@react-native-async-storage/async-storage', () => ({
      __esModule: true,
      default: {
        getItem: jest.fn(async () => null),
        setItem: jest.fn(async () => undefined),
      },
    }));
    jest.doMock('expo-calendar', () => ({ EntityTypes: { EVENT: 'event' } }));
    jest.doMock('expo-calendar/legacy', () => ({}));

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('./calendarExportService') as CalendarExportModule;
    const outcome = await mod.exportAppointmentToCalendar(
      'acct-1',
      'Father',
      'Africa/Cairo',
      makeScheduledAppointment(),
    );
    expect(outcome).toMatchObject({ status: 'error', code: 'unsupported' });
  });
});
