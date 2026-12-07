import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

export type NotificationPermission = 'granted' | 'denied' | 'undetermined';

const ANDROID_CHANNEL_ID = 'medication-reminders';
export const APPOINTMENT_ANDROID_CHANNEL_ID = 'appointment-reminders';

export type ScheduledNotificationInfo = {
  identifier: string;
  title: string | null;
  body: string | null;
  triggerTimestampMs: number | null;
};

function isUnavailabilityError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; code?: unknown; message?: unknown };
  const name = typeof candidate.name === 'string' ? candidate.name : '';
  const code = typeof candidate.code === 'string' ? candidate.code : '';
  const message = typeof candidate.message === 'string' ? candidate.message : '';
  return (
    name === 'UnavailabilityError' ||
    code === 'ERR_UNAVAILABLE' ||
    /not available|unavailable|not supported/i.test(message)
  );
}

// Show reminders even while the app is open.
if (Platform.OS !== 'web') {
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  } catch {
    // Ignore in unsupported Expo runtimes so the rest of the app still loads cleanly.
  }
}

/** Scheduled phone notifications are not available in the browser. */
export function notificationsSupported(): boolean {
  if (Platform.OS === 'web') return false;
  return typeof Notifications.scheduleNotificationAsync === 'function';
}

export async function getNotificationPermission(): Promise<NotificationPermission> {
  if (!notificationsSupported()) return 'denied';
  try {
    const { status } = await Notifications.getPermissionsAsync();
    return status as NotificationPermission;
  } catch (error) {
    if (isUnavailabilityError(error)) return 'denied';
    throw error;
  }
}

async function ensureChannel(channelId: string, name: string): Promise<void> {
  if (!notificationsSupported() || Platform.OS !== 'android') return;
  try {
    await Notifications.setNotificationChannelAsync(channelId, {
      name,
      importance: Notifications.AndroidImportance.HIGH,
    });
  } catch (error) {
    if (!isUnavailabilityError(error)) throw error;
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!notificationsSupported()) return 'denied';
  try {
    await ensureChannel(ANDROID_CHANNEL_ID, 'Medication reminders');
    const { status } = await Notifications.requestPermissionsAsync();
    return status as NotificationPermission;
  } catch (error) {
    if (isUnavailabilityError(error)) return 'denied';
    throw error;
  }
}

export async function requestAppointmentNotificationPermission(): Promise<NotificationPermission> {
  if (!notificationsSupported()) return 'denied';
  try {
    await ensureChannel(APPOINTMENT_ANDROID_CHANNEL_ID, 'Appointment reminders');
    const { status } = await Notifications.requestPermissionsAsync();
    return status as NotificationPermission;
  } catch (error) {
    if (isUnavailabilityError(error)) return 'denied';
    throw error;
  }
}

export async function ensureAppointmentNotificationChannel(): Promise<void> {
  await ensureChannel(APPOINTMENT_ANDROID_CHANNEL_ID, 'Appointment reminders');
}

/** Schedules one notification at an exact time. Returns its id, used to cancel it later. */
export async function scheduleNotification(title: string, body: string, at: Date): Promise<string> {
  return Notifications.scheduleNotificationAsync({
    content: { title, body },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, channelId: ANDROID_CHANNEL_ID },
  });
}

/** Schedules one notification with an explicit identifier (e.g. `mf-apt:...`) and optional channel. */
export async function scheduleIdentifiedNotification(
  identifier: string,
  title: string,
  body: string,
  at: Date,
  channelId: string = APPOINTMENT_ANDROID_CHANNEL_ID,
): Promise<string> {
  return Notifications.scheduleNotificationAsync({
    identifier,
    content: { title, body },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, channelId },
  });
}

function extractTriggerTimestampMs(trigger: unknown): number | null {
  if (!trigger || typeof trigger !== 'object') return null;
  const candidate = trigger as { value?: unknown; date?: unknown };
  if (typeof candidate.value === 'number' && Number.isFinite(candidate.value)) return candidate.value;
  if (candidate.date instanceof Date) return candidate.date.getTime();
  if (typeof candidate.date === 'number' && Number.isFinite(candidate.date)) return candidate.date;
  return null;
}

/** Lists OS-scheduled notifications matching a prefix, or null if listing is unsupported. */
export async function getScheduledNotificationsByPrefix(prefix: string): Promise<ScheduledNotificationInfo[] | null> {
  if (!notificationsSupported() || typeof Notifications.getAllScheduledNotificationsAsync !== 'function') {
    return null;
  }
  try {
    const requests = await Notifications.getAllScheduledNotificationsAsync();
    return requests
      .filter((request) => request.identifier.startsWith(prefix))
      .map((request) => ({
        identifier: request.identifier,
        title: request.content?.title ?? null,
        body: request.content?.body ?? null,
        triggerTimestampMs: extractTriggerTimestampMs(request.trigger),
      }));
  } catch (error) {
    if (isUnavailabilityError(error)) return null;
    throw error;
  }
}

export async function cancelNotifications(ids: string[]): Promise<void> {
  if (!notificationsSupported() || ids.length === 0) return;
  try {
    await Promise.all(ids.map((id) => Notifications.cancelScheduledNotificationAsync(id)));
  } catch (error) {
    if (!isUnavailabilityError(error)) throw error;
  }
}
