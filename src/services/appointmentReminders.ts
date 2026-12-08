import AsyncStorage from '@react-native-async-storage/async-storage';

import type { Appointment, AppointmentStatus } from '../models/Appointment';
import { dayParts, safeTimeZone, zoneLabel } from '../models/dateTime';
import { toAppError } from '../models/errors';
import { capitalize } from '../models/text';
import {
  APPOINTMENT_ANDROID_CHANNEL_ID,
  cancelNotifications,
  ensureAppointmentNotificationChannel,
  getNotificationPermission,
  getScheduledNotificationsByPrefix,
  notificationsSupported,
  requestAppointmentNotificationPermission,
  scheduleIdentifiedNotification,
  type NotificationPermission,
  type ScheduledNotificationInfo,
} from './notificationService';

export const APPOINTMENT_NOTIFICATION_PREFIX = 'mf-apt:';
export const GLOBAL_APPOINTMENT_NOTIFICATION_BUDGET = 20;
export const DEFAULT_APPOINTMENT_REMINDER_OFFSETS = [60] as const;

export const APPOINTMENT_REMINDER_OFFSET_OPTIONS = [
  { minutes: 1440, label: '1 day before' },
  { minutes: 60, label: '1 hour before' },
  { minutes: 15, label: '15 min before' },
  { minutes: 0, label: 'At time' },
] as const;

export type AppointmentReminderSnapshot = {
  id: string;
  doctorName: string;
  startsAt: string;
  location: string | null;
  status: AppointmentStatus;
};

export type AppointmentProfileContext = {
  id: string;
  name: string;
  timeZone: string;
};

export type AppointmentReminderSettings = {
  enabled: boolean;
  reminderOffsetsMinutes: number[];
};

type ScheduledNotificationRecord = {
  identifier: string;
  profileId: string;
  appointmentId: string;
  triggerAtMs: number;
  title: string;
  body: string;
};

type ProfileAppointmentReminderState = {
  enabled: boolean;
  profileName: string;
  timeZone: string;
  reminderOffsetsMinutes: number[];
  appointments: AppointmentReminderSnapshot[];
};

type AccountAppointmentReminderState = {
  profiles: Record<string, ProfileAppointmentReminderState>;
  scheduled: Record<string, ScheduledNotificationRecord>;
};

export type AppointmentReminderStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

export type AppointmentNotificationPort = {
  isSupported(): boolean;
  getPermission(): Promise<NotificationPermission>;
  requestPermission(): Promise<NotificationPermission>;
  ensureChannel(): Promise<void>;
  schedule(identifier: string, title: string, body: string, at: Date): Promise<string>;
  cancel(ids: string[]): Promise<void>;
  listByPrefix(prefix: string): Promise<ScheduledNotificationInfo[] | null>;
};

export type AppointmentReminderDeps = {
  storage: AppointmentReminderStorage;
  notifications: AppointmentNotificationPort;
  now?: () => number;
};

function accountStorageKey(accountId: string): string {
  return `medifamily:appointment-reminders:v1:account:${accountId}`;
}

export function normalizeReminderOffsets(offsets: readonly number[]): number[] {
  const valid = Array.from(
    new Set(
      offsets.filter((value) => typeof value === 'number' && Number.isInteger(value) && value >= 0),
    ),
  ).sort((a, b) => b - a);
  return valid.length > 0 ? valid : [...DEFAULT_APPOINTMENT_REMINDER_OFFSETS];
}

export function makeAppointmentNotificationId(
  accountId: string,
  profileId: string,
  appointmentId: string,
  offsetMinutes: number,
): string {
  return `${APPOINTMENT_NOTIFICATION_PREFIX}${accountId}:${profileId}:${appointmentId}:${offsetMinutes}`;
}

function formatOffsetLead(offsetMinutes: number): string {
  if (offsetMinutes <= 0) return 'Now';
  if (offsetMinutes === 1440) return 'In 1 day';
  if (offsetMinutes === 60) return 'In 1 hour';
  if (offsetMinutes % 60 === 0) return `In ${offsetMinutes / 60} hours`;
  return `In ${offsetMinutes} min`;
}

export function formatAppointmentNotificationContent(
  profileName: string,
  timeZone: string,
  appointment: Pick<AppointmentReminderSnapshot, 'doctorName' | 'startsAt' | 'location'>,
  offsetMinutes: number,
): { title: string; body: string } {
  const zone = safeTimeZone(timeZone);
  const parts = dayParts(appointment.startsAt, zone);
  const month = capitalize(parts.month.toLowerCase());
  const where = appointment.location ? ` · ${appointment.location}` : '';
  return {
    title: `${profileName}: ${appointment.doctorName}`,
    body: `${formatOffsetLead(offsetMinutes)} · ${Number(parts.day)} ${month} at ${parts.time} (${zoneLabel(zone)})${where}`,
  };
}

function toSnapshot(appointment: Appointment): AppointmentReminderSnapshot {
  return {
    id: appointment.id,
    doctorName: appointment.doctorName,
    startsAt: appointment.startsAt,
    location: appointment.location,
    status: appointment.status,
  };
}

export function buildAppointmentReminderCandidates(
  accountId: string,
  profiles: Record<string, ProfileAppointmentReminderState>,
  nowMs: number,
  budget: number = GLOBAL_APPOINTMENT_NOTIFICATION_BUDGET,
): ScheduledNotificationRecord[] {
  const seen = new Set<string>();
  const candidates: ScheduledNotificationRecord[] = [];

  for (const [profileId, profileState] of Object.entries(profiles)) {
    if (!profileState.enabled) continue;
    const offsets = normalizeReminderOffsets(profileState.reminderOffsetsMinutes);
    const zone = safeTimeZone(profileState.timeZone);

    for (const appointment of profileState.appointments) {
      if (appointment.status !== 'scheduled') continue;
      const startsAtMs = Date.parse(appointment.startsAt);
      if (!Number.isFinite(startsAtMs)) continue;

      for (const offsetMinutes of offsets) {
        const triggerAtMs = startsAtMs - offsetMinutes * 60_000;
        if (triggerAtMs <= nowMs) continue;

        const identifier = makeAppointmentNotificationId(accountId, profileId, appointment.id, offsetMinutes);
        if (seen.has(identifier)) continue;
        seen.add(identifier);

        const { title, body } = formatAppointmentNotificationContent(
          profileState.profileName,
          zone,
          appointment,
          offsetMinutes,
        );
        candidates.push({
          identifier,
          profileId,
          appointmentId: appointment.id,
          triggerAtMs,
          title,
          body,
        });
      }
    }
  }

  candidates.sort((a, b) => a.triggerAtMs - b.triggerAtMs || a.identifier.localeCompare(b.identifier));
  return candidates.slice(0, Math.max(0, budget));
}

function emptyAccountState(): AccountAppointmentReminderState {
  return { profiles: {}, scheduled: {} };
}

function parseAccountState(raw: string | null): AccountAppointmentReminderState {
  if (!raw) return emptyAccountState();
  try {
    const parsed = JSON.parse(raw) as Partial<AccountAppointmentReminderState>;
    const profiles: Record<string, ProfileAppointmentReminderState> = {};
    for (const [profileId, value] of Object.entries(parsed.profiles ?? {})) {
      if (!value || typeof value !== 'object') continue;
      profiles[profileId] = {
        enabled: value.enabled === true,
        profileName: typeof value.profileName === 'string' && value.profileName ? value.profileName : 'Profile',
        timeZone: safeTimeZone(value.timeZone),
        reminderOffsetsMinutes: normalizeReminderOffsets(Array.isArray(value.reminderOffsetsMinutes) ? value.reminderOffsetsMinutes : []),
        appointments: Array.isArray(value.appointments) ? value.appointments : [],
      };
    }
    const scheduled: Record<string, ScheduledNotificationRecord> = {};
    for (const [identifier, record] of Object.entries(parsed.scheduled ?? {})) {
      if (!identifier.startsWith(APPOINTMENT_NOTIFICATION_PREFIX) || !record || typeof record !== 'object') continue;
      if (typeof record.triggerAtMs !== 'number' || typeof record.title !== 'string' || typeof record.body !== 'string') continue;
      scheduled[identifier] = {
        identifier,
        profileId: typeof record.profileId === 'string' ? record.profileId : '',
        appointmentId: typeof record.appointmentId === 'string' ? record.appointmentId : '',
        triggerAtMs: record.triggerAtMs,
        title: record.title,
        body: record.body,
      };
    }
    return { profiles, scheduled };
  } catch {
    return emptyAccountState();
  }
}

function matchesExistingRecord(
  desired: ScheduledNotificationRecord,
  tracked: ScheduledNotificationRecord | undefined,
  osEntry: ScheduledNotificationInfo | undefined,
  osListingSupported: boolean,
): boolean {
  if (!tracked) return false;
  const sameContent =
    tracked.triggerAtMs === desired.triggerAtMs &&
    tracked.title === desired.title &&
    tracked.body === desired.body;
  if (!sameContent) return false;
  if (!osListingSupported) return true;
  if (!osEntry) return false;
  if (osEntry.triggerTimestampMs !== null && Math.abs(osEntry.triggerTimestampMs - desired.triggerAtMs) > 1000) {
    return false;
  }
  if (osEntry.title !== null && osEntry.title !== desired.title) return false;
  if (osEntry.body !== null && osEntry.body !== desired.body) return false;
  return true;
}

export function createAppointmentReminderManager({
  storage,
  notifications,
  now = () => Date.now(),
}: AppointmentReminderDeps) {
  let queue: Promise<unknown> = Promise.resolve();
  let activeAccountId: string | null | undefined;

  function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task, task);
    queue = result.catch(() => undefined);
    return result;
  }

  async function loadState(accountId: string): Promise<AccountAppointmentReminderState> {
    return parseAccountState(await storage.getItem(accountStorageKey(accountId)));
  }

  async function saveState(accountId: string, state: AccountAppointmentReminderState): Promise<void> {
    await storage.setItem(accountStorageKey(accountId), JSON.stringify(state));
  }

  async function reconcileState(accountId: string, state: AccountAppointmentReminderState): Promise<void> {
    if (!notifications.isSupported()) {
      await saveState(accountId, state);
      return;
    }

    const permission = await notifications.getPermission();
    const desiredList =
      permission === 'granted'
        ? buildAppointmentReminderCandidates(accountId, state.profiles, now(), GLOBAL_APPOINTMENT_NOTIFICATION_BUDGET)
        : [];
    const desiredMap = new Map(desiredList.map((item) => [item.identifier, item]));

    const osListed = await notifications.listByPrefix(APPOINTMENT_NOTIFICATION_PREFIX);
    const osListingSupported = osListed !== null;
    const osMap = new Map((osListed ?? []).map((item) => [item.identifier, item]));

    const toCancel = new Set<string>();
    for (const id of Object.keys(state.scheduled)) {
      if (!desiredMap.has(id)) toCancel.add(id);
    }
    for (const id of osMap.keys()) {
      if (!desiredMap.has(id)) toCancel.add(id);
    }

    const toSchedule: ScheduledNotificationRecord[] = [];
    for (const desired of desiredList) {
      const tracked = state.scheduled[desired.identifier];
      const osEntry = osMap.get(desired.identifier);
      if (matchesExistingRecord(desired, tracked, osEntry, osListingSupported)) {
        continue;
      }
      if (tracked || osEntry) toCancel.add(desired.identifier);
      toSchedule.push(desired);
    }

    if (toCancel.size > 0) {
      await notifications.cancel(Array.from(toCancel));
      for (const id of toCancel) {
        delete state.scheduled[id];
      }
    }

    if (toSchedule.length > 0) {
      await notifications.ensureChannel();
    }

    let firstError: unknown = null;
    for (const item of toSchedule) {
      try {
        await notifications.schedule(item.identifier, item.title, item.body, new Date(item.triggerAtMs));
        state.scheduled[item.identifier] = item;
      } catch (error) {
        firstError ??= error;
      }
    }

    await saveState(accountId, state);
    if (firstError) throw firstError;
  }

  function ensureProfileEntry(
    state: AccountAppointmentReminderState,
    profileId: string,
    profileName?: string,
    timeZone?: string,
  ): ProfileAppointmentReminderState {
    const existing = state.profiles[profileId];
    if (existing) {
      if (profileName) existing.profileName = profileName;
      if (timeZone) existing.timeZone = safeTimeZone(timeZone);
      return existing;
    }
    const created: ProfileAppointmentReminderState = {
      enabled: false,
      profileName: profileName || 'Profile',
      timeZone: safeTimeZone(timeZone),
      reminderOffsetsMinutes: [...DEFAULT_APPOINTMENT_REMINDER_OFFSETS],
      appointments: [],
    };
    state.profiles[profileId] = created;
    return created;
  }

  return {
    async getProfileSettings(accountId: string, profileId: string): Promise<AppointmentReminderSettings> {
      const state = await loadState(accountId);
      const profile = state.profiles[profileId];
      return {
        enabled: profile?.enabled === true,
        reminderOffsetsMinutes: normalizeReminderOffsets(profile?.reminderOffsetsMinutes ?? []),
      };
    },

    async setProfileEnabled(
      accountId: string,
      profileId: string,
      enabled: boolean,
      profile?: AppointmentProfileContext,
    ): Promise<void> {
      return oneAtATime(async () => {
        const state = await loadState(accountId);
        const entry = ensureProfileEntry(state, profileId, profile?.name, profile?.timeZone);
        entry.enabled = enabled;
        await reconcileState(accountId, state);
      });
    },

    async setProfileReminderOffsets(
      accountId: string,
      profileId: string,
      offsets: readonly number[],
      profile?: AppointmentProfileContext,
    ): Promise<number[]> {
      return oneAtATime(async () => {
        const state = await loadState(accountId);
        const entry = ensureProfileEntry(state, profileId, profile?.name, profile?.timeZone);
        const normalized = normalizeReminderOffsets(offsets);
        entry.reminderOffsetsMinutes = normalized;
        await reconcileState(accountId, state);
        return normalized;
      });
    },

    async syncProfileAppointments(
      accountId: string,
      profile: AppointmentProfileContext,
      appointments: Appointment[],
    ): Promise<void> {
      return oneAtATime(async () => {
        const state = await loadState(accountId);
        const entry = ensureProfileEntry(state, profile.id, profile.name, profile.timeZone);
        entry.appointments = appointments.filter((a) => a.status === 'scheduled').map(toSnapshot);
        await reconcileState(accountId, state);
      });
    },

    async clearProfileAppointments(accountId: string, profileId: string): Promise<void> {
      return oneAtATime(async () => {
        const state = await loadState(accountId);
        delete state.profiles[profileId];
        await reconcileState(accountId, state);
      });
    },

    async reconcileAccount(
      accountId: string,
      accessibleProfiles: AppointmentProfileContext[],
      fetchAppointments: (profileId: string) => Promise<Appointment[]>,
    ): Promise<void> {
      return oneAtATime(async () => {
        const state = await loadState(accountId);
        const accessibleMap = new Map(accessibleProfiles.map((p) => [p.id, p]));

        for (const existingProfileId of Object.keys(state.profiles)) {
          if (!accessibleMap.has(existingProfileId)) {
            delete state.profiles[existingProfileId];
          }
        }

        for (const [profileId, entry] of Object.entries(state.profiles)) {
          if (!entry.enabled) continue;
          const profileInfo = accessibleMap.get(profileId);
          if (!profileInfo) continue;
          entry.profileName = profileInfo.name;
          entry.timeZone = safeTimeZone(profileInfo.timeZone);

          try {
            const loaded = await fetchAppointments(profileId);
            entry.appointments = loaded.filter((a) => a.status === 'scheduled').map(toSnapshot);
          } catch (error) {
            const code = toAppError(error).code;
            if (code === 'not_found' || code === 'not_allowed') {
              delete state.profiles[profileId];
            }
          }
        }

        await reconcileState(accountId, state);
      });
    },

    async handleAccountChange(nextAccountId: string | null): Promise<void> {
      return oneAtATime(async () => {
        if (activeAccountId === nextAccountId && nextAccountId !== null) return;
        const previousAccountId = activeAccountId;
        activeAccountId = nextAccountId;

        if (!notifications.isSupported()) {
          if (previousAccountId) {
            const prevState = await loadState(previousAccountId);
            prevState.scheduled = {};
            await saveState(previousAccountId, prevState);
          }
          return;
        }

        const idsToCancel = new Set<string>();
        if (previousAccountId) {
          const prevState = await loadState(previousAccountId);
          for (const id of Object.keys(prevState.scheduled)) idsToCancel.add(id);
          prevState.scheduled = {};
          await saveState(previousAccountId, prevState);
        }

        const osListed = await notifications.listByPrefix(APPOINTMENT_NOTIFICATION_PREFIX);
        for (const item of osListed ?? []) {
          if (nextAccountId === null || !item.identifier.startsWith(`${APPOINTMENT_NOTIFICATION_PREFIX}${nextAccountId}:`)) {
            idsToCancel.add(item.identifier);
          }
        }

        if (idsToCancel.size > 0) {
          await notifications.cancel(Array.from(idsToCancel));
        }
      });
    },

    async hasTrackedActivity(accountId: string): Promise<boolean> {
      const state = await loadState(accountId);
      if (Object.keys(state.scheduled).length > 0) return true;
      if (Object.values(state.profiles).some((profile) => profile.enabled)) return true;
      if (!notifications.isSupported()) return false;
      const osListed = await notifications.listByPrefix(APPOINTMENT_NOTIFICATION_PREFIX);
      return (osListed?.length ?? 0) > 0;
    },
  };
}

const defaultNotificationsPort: AppointmentNotificationPort = {
  isSupported: notificationsSupported,
  getPermission: getNotificationPermission,
  requestPermission: requestAppointmentNotificationPermission,
  ensureChannel: ensureAppointmentNotificationChannel,
  schedule: (identifier, title, body, at) =>
    scheduleIdentifiedNotification(identifier, title, body, at, APPOINTMENT_ANDROID_CHANNEL_ID),
  cancel: cancelNotifications,
  listByPrefix: getScheduledNotificationsByPrefix,
};

export const appointmentReminderManager = createAppointmentReminderManager({
  storage: AsyncStorage,
  notifications: defaultNotificationsPort,
});

export function getAppointmentReminderSettings(accountId: string, profileId: string) {
  return appointmentReminderManager.getProfileSettings(accountId, profileId);
}

export function setAppointmentRemindersEnabled(
  accountId: string,
  profileId: string,
  enabled: boolean,
  profile?: AppointmentProfileContext,
) {
  return appointmentReminderManager.setProfileEnabled(accountId, profileId, enabled, profile);
}

export function setAppointmentReminderOffsets(
  accountId: string,
  profileId: string,
  offsets: readonly number[],
  profile?: AppointmentProfileContext,
) {
  return appointmentReminderManager.setProfileReminderOffsets(accountId, profileId, offsets, profile);
}

export function syncProfileAppointmentReminders(
  accountId: string,
  profile: AppointmentProfileContext,
  appointments: Appointment[],
) {
  return appointmentReminderManager.syncProfileAppointments(accountId, profile, appointments);
}

export function clearProfileAppointmentReminders(accountId: string, profileId: string) {
  return appointmentReminderManager.clearProfileAppointments(accountId, profileId);
}

export function reconcileAccountAppointmentReminders(
  accountId: string,
  accessibleProfiles: AppointmentProfileContext[],
  fetchAppointments: (profileId: string) => Promise<Appointment[]>,
) {
  return appointmentReminderManager.reconcileAccount(accountId, accessibleProfiles, fetchAppointments);
}

export function handleAppointmentReminderAccountChange(accountId: string | null) {
  return appointmentReminderManager.handleAccountChange(accountId);
}

export function hasActiveAppointmentReminders(accountId: string) {
  return appointmentReminderManager.hasTrackedActivity(accountId);
}
