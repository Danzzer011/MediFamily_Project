import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Calendar from 'expo-calendar';
import * as LegacyCalendar from 'expo-calendar/legacy';
import { Platform } from 'react-native';

import type { Appointment } from '../models/Appointment';
import { safeTimeZone } from '../models/dateTime';

export const DEFAULT_APPOINTMENT_DURATION_MINUTES = 30;

export type CalendarExportOutcome =
  | { status: 'exported'; appointmentId: string; eventId: string; message: string }
  | { status: 'already_exported'; appointmentId: string; message: string }
  | { status: 'cancelled'; appointmentId: string; message: string }
  | {
      status: 'error';
      appointmentId: string;
      code: 'not_scheduled' | 'unsupported' | 'permission_denied' | 'no_calendar' | 'failed';
      message: string;
    };

export type CalendarPermissionState = 'granted' | 'denied' | 'undetermined';

export type CalendarEventPayload = {
  title: string;
  startDate: Date;
  endDate: Date;
  timeZone: string;
  endTimeZone: string;
  location?: string;
  notes: string;
  allDay: false;
};

export type CalendarExportStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

export type NativeCalendarPort = {
  isSupported(): boolean;
  getPermission(): Promise<CalendarPermissionState>;
  requestPermission(): Promise<CalendarPermissionState>;
  createEvent(payload: CalendarEventPayload): Promise<string>;
};

export type CalendarExporterDeps = {
  storage: CalendarExportStorage;
  calendar: NativeCalendarPort;
};

class CalendarNoTargetError extends Error {
  constructor() {
    super('No writable calendar was found on this device.');
    this.name = 'CalendarNoTargetError';
  }
}

class CalendarUnsupportedError extends Error {
  constructor() {
    super('Calendar export is not supported in this environment.');
    this.name = 'CalendarUnsupportedError';
  }
}

class CalendarCancelledError extends Error {
  constructor() {
    super('Calendar export was cancelled.');
    this.name = 'CalendarCancelledError';
  }
}

function exportsStorageKey(accountId: string): string {
  return `medifamily:calendar-exports:v1:${accountId}`;
}

function isExpoGoOrUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; code?: unknown; message?: unknown };
  const name = typeof candidate.name === 'string' ? candidate.name : '';
  const code = typeof candidate.code === 'string' ? candidate.code : '';
  const message = typeof candidate.message === 'string' ? candidate.message : '';
  return (
    name === 'UnavailabilityError' ||
    code === 'ERR_UNAVAILABLE' ||
    /not available in expo go|not yet available in the expo go|not available on web|unavailable|not supported/i.test(
      message,
    )
  );
}

function isCancellationError(error: unknown): boolean {
  if (error instanceof CalendarCancelledError) return true;
  if (!error || typeof error !== 'object') return false;
  const message = typeof (error as { message?: unknown }).message === 'string'
    ? (error as { message: string }).message
    : '';
  return /cancel|dismiss/i.test(message);
}

export type WritableCalendarCandidate = {
  id: string;
  allowsModifications?: boolean;
  isPrimary?: boolean;
  isVisible?: boolean;
  isSynced?: boolean;
  accessLevel?: string;
};

export function selectWritableCalendar<T extends WritableCalendarCandidate>(calendars: T[]): T | null {
  const writable = calendars.filter((c) => c.allowsModifications !== false && c.isSynced !== false);
  if (writable.length === 0) return null;

  const accessRank = (level?: string): number => {
    switch (level) {
      case 'owner':
      case 'root':
        return 4;
      case 'editor':
        return 3;
      case 'contributor':
        return 2;
      default:
        return 1;
    }
  };

  return [...writable].sort((a, b) => {
    const primaryDiff = Number(b.isPrimary === true) - Number(a.isPrimary === true);
    if (primaryDiff !== 0) return primaryDiff;
    const visibleDiff = Number(b.isVisible !== false) - Number(a.isVisible !== false);
    if (visibleDiff !== 0) return visibleDiff;
    return accessRank(b.accessLevel) - accessRank(a.accessLevel);
  })[0];
}

function mapPermissionResponse(response: { granted?: boolean; status?: string }): CalendarPermissionState {
  if (response.granted || response.status === 'granted') return 'granted';
  if (response.status === 'undetermined') return 'undetermined';
  return 'denied';
}

async function loadExportedSet(storage: CalendarExportStorage, accountId: string): Promise<Set<string>> {
  const raw = await storage.getItem(exportsStorageKey(accountId));
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === 'string'));
  } catch {
    return new Set();
  }
}

async function recordExportedId(
  storage: CalendarExportStorage,
  accountId: string,
  appointmentId: string,
): Promise<void> {
  const existing = await loadExportedSet(storage, accountId);
  if (existing.has(appointmentId)) return;
  existing.add(appointmentId);
  await storage.setItem(exportsStorageKey(accountId), JSON.stringify(Array.from(existing)));
}

export type CalendarExportOptions = {
  /** Sensitive medical notes are omitted unless the user explicitly consents. */
  includeNotes?: boolean;
};

export function buildCalendarEventPayload(
  appointment: Appointment,
  profileName: string,
  timeZone: string,
  options: CalendarExportOptions = {},
): CalendarEventPayload {
  const startMs = Date.parse(appointment.startsAt);
  if (!Number.isFinite(startMs)) {
    throw new Error('Invalid appointment start time.');
  }
  const zone = safeTimeZone(timeZone);
  const startDate = new Date(startMs);
  const endDate = new Date(startMs + DEFAULT_APPOINTMENT_DURATION_MINUTES * 60_000);
  const includeNotes = options.includeNotes === true;
  const notes = [
    includeNotes ? appointment.notes : null,
    'One-time export from MediFamily. Later changes or deletions in MediFamily do not sync to your calendar.',
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    title: `${profileName}: ${appointment.doctorName}`,
    startDate,
    endDate,
    timeZone: zone,
    endTimeZone: zone,
    ...(appointment.location ? { location: appointment.location } : {}),
    notes,
    allDay: false,
  };
}

export function createCalendarExporter({ storage, calendar }: CalendarExporterDeps) {
  const inFlight = new Set<string>();

  return {
    async getExportedAppointmentIds(accountId: string): Promise<Set<string>> {
      return loadExportedSet(storage, accountId);
    },

    async exportAppointment(
      accountId: string,
      profileName: string,
      timeZone: string,
      appointment: Appointment,
      options: CalendarExportOptions = {},
    ): Promise<CalendarExportOutcome> {
      if (appointment.status !== 'scheduled') {
        return {
          status: 'error',
          appointmentId: appointment.id,
          code: 'not_scheduled',
          message: 'Only scheduled appointments can be exported to your calendar.',
        };
      }

      let payload: CalendarEventPayload;
      try {
        payload = buildCalendarEventPayload(appointment, profileName, timeZone, options);
      } catch {
        return {
          status: 'error',
          appointmentId: appointment.id,
          code: 'failed',
          message: 'Could not export this appointment because its date or time is invalid.',
        };
      }

      const flightKey = `${accountId}:${appointment.id}`;
      if (inFlight.has(flightKey)) {
        return {
          status: 'error',
          appointmentId: appointment.id,
          code: 'failed',
          message: 'This appointment is already being exported.',
        };
      }

      inFlight.add(flightKey);
      try {
        const exported = await loadExportedSet(storage, accountId);
        if (exported.has(appointment.id)) {
          return {
            status: 'already_exported',
            appointmentId: appointment.id,
            message: 'This appointment was already exported to your calendar.',
          };
        }

        if (!calendar.isSupported()) {
          return {
            status: 'error',
            appointmentId: appointment.id,
            code: 'unsupported',
            message: 'Calendar export uses your phone’s calendar app and is not available in the browser.',
          };
        }

        let permission = await calendar.getPermission();
        if (permission !== 'granted') {
          permission = await calendar.requestPermission();
        }

        if (permission === 'undetermined') {
          return {
            status: 'cancelled',
            appointmentId: appointment.id,
            message: 'Calendar export was cancelled.',
          };
        }

        if (permission !== 'granted') {
          return {
            status: 'error',
            appointmentId: appointment.id,
            code: 'permission_denied',
            message:
              'Calendar permission is turned off for MediFamily. Allow calendar access in your phone’s settings, then try again.',
          };
        }

        const eventId = await calendar.createEvent(payload);
        await recordExportedId(storage, accountId, appointment.id);
        return {
          status: 'exported',
          appointmentId: appointment.id,
          eventId,
          message: `Exported a one-time copy of the visit with ${appointment.doctorName} to your calendar. Changes made afterwards will not sync.`,
        };
      } catch (error) {
        if (isCancellationError(error)) {
          return {
            status: 'cancelled',
            appointmentId: appointment.id,
            message: 'Calendar export was cancelled.',
          };
        }
        if (error instanceof CalendarUnsupportedError || isExpoGoOrUnavailableError(error)) {
          return {
            status: 'error',
            appointmentId: appointment.id,
            code: 'unsupported',
            message: 'Native calendar export is not supported in this environment.',
          };
        }
        if (error instanceof CalendarNoTargetError) {
          return {
            status: 'error',
            appointmentId: appointment.id,
            code: 'no_calendar',
            message: 'No writable calendar was found on this device. Add or enable a calendar account and try again.',
          };
        }
        return {
          status: 'error',
          appointmentId: appointment.id,
          code: 'failed',
          message: 'Could not export this appointment to your calendar. Please try again.',
        };
      } finally {
        inFlight.delete(flightKey);
      }
    },
  };
}

const defaultNativeCalendarPort: NativeCalendarPort = {
  isSupported() {
    return Platform.OS !== 'web';
  },

  async getPermission() {
    if (Platform.OS === 'web') return 'denied';
    try {
      return mapPermissionResponse(await Calendar.getCalendarPermissions(false));
    } catch (error) {
      if (!isExpoGoOrUnavailableError(error)) throw error;
      try {
        return mapPermissionResponse(await LegacyCalendar.getCalendarPermissionsAsync());
      } catch (legacyError) {
        if (isExpoGoOrUnavailableError(legacyError)) throw new CalendarUnsupportedError();
        throw legacyError;
      }
    }
  },

  async requestPermission() {
    if (Platform.OS === 'web') return 'denied';
    try {
      return mapPermissionResponse(await Calendar.requestCalendarPermissions(false));
    } catch (error) {
      if (!isExpoGoOrUnavailableError(error)) throw error;
      try {
        return mapPermissionResponse(await LegacyCalendar.requestCalendarPermissionsAsync());
      } catch (legacyError) {
        if (isExpoGoOrUnavailableError(legacyError)) throw new CalendarUnsupportedError();
        throw legacyError;
      }
    }
  },

  async createEvent(payload) {
    if (Platform.OS === 'web') throw new CalendarUnsupportedError();

    // Try Expo SDK 57 Calendar API first; fall back to expo-calendar/legacy in Expo Go.
    try {
      let target: Calendar.ExpoCalendar | null = null;
      if (Platform.OS === 'ios') {
        try {
          const def = Calendar.getDefaultCalendarSync();
          if (def.allowsModifications !== false) target = def;
        } catch (err) {
          if (isExpoGoOrUnavailableError(err)) throw err;
        }
      }
      if (!target) {
        const calendars = await Calendar.getCalendars(Calendar.EntityTypes.EVENT);
        target = selectWritableCalendar(calendars);
      }
      if (!target) throw new CalendarNoTargetError();
      const created = await target.createEvent(payload);
      return created.id;
    } catch (error) {
      if (error instanceof CalendarNoTargetError || !isExpoGoOrUnavailableError(error)) {
        throw error;
      }
    }

    const available = await LegacyCalendar.isAvailableAsync().catch(() => false);
    if (!available) throw new CalendarUnsupportedError();

    let targetId: string | null = null;
    if (Platform.OS === 'ios') {
      try {
        const def = await LegacyCalendar.getDefaultCalendarAsync();
        if (def && def.allowsModifications !== false) targetId = def.id;
      } catch {
        // Fall back to getCalendarsAsync below.
      }
    }
    if (!targetId) {
      const calendars = await LegacyCalendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
      targetId = selectWritableCalendar(calendars)?.id ?? null;
    }
    if (!targetId) throw new CalendarNoTargetError();
    return LegacyCalendar.createEventAsync(targetId, payload);
  },
};

export const calendarExporter = createCalendarExporter({
  storage: AsyncStorage,
  calendar: defaultNativeCalendarPort,
});

export function exportAppointmentToCalendar(
  accountId: string,
  profileName: string,
  timeZone: string,
  appointment: Appointment,
  options: CalendarExportOptions = {},
) {
  return calendarExporter.exportAppointment(accountId, profileName, timeZone, appointment, options);
}

export function getExportedAppointmentIds(accountId: string) {
  return calendarExporter.getExportedAppointmentIds(accountId);
}
