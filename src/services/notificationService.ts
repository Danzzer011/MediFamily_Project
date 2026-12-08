import Constants, { ExecutionEnvironment } from 'expo-constants';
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

type NotificationsModule = typeof import('expo-notifications');

/** Why scheduled notifications cannot be used here, or null when they can. */
export type NotificationsUnavailableReason = 'web' | 'expo_go_android' | null;

// Expo Go on Android (SDK 53+) no longer contains expo-notifications' native modules:
// even importing the library throws "Cannot find native module 'ExpoTopicSubscriptionModule'"
// and crashes the whole app (found by Daniel on 3 Dec 2026). So the library is only loaded
// where it works: an Android development/production build, iOS, never the browser.
export function notificationsUnavailableReason(): NotificationsUnavailableReason {
  if (Platform.OS === 'web') return 'web';
  if (Platform.OS === 'android' && Constants.executionEnvironment === ExecutionEnvironment.StoreClient) {
    return 'expo_go_android';
  }
  return null;
}

/** Scheduled phone notifications are not available in the browser or in Expo Go on Android. */
export function notificationsSupported(): boolean {
  return notificationsUnavailableReason() === null;
}

let loaded: NotificationsModule | null = null;

// Loads expo-notifications on first use (never at app start), and shows reminders even while
// the app is open. Only call after notificationsSupported() returned true.
function notifications(): NotificationsModule {
  if (!loaded) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    loaded = require('expo-notifications') as NotificationsModule;
    try {
      loaded.setNotificationHandler({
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
  return loaded;
}

/** Prepares notifications at app start where supported, so reminders also show while the app is open. */
export function prepareNotifications(): void {
  if (notificationsSupported()) notifications();
}

export async function getNotificationPermission(): Promise<NotificationPermission> {
  if (!notificationsSupported()) return 'denied';
  try {
    const { status } = await notifications().getPermissionsAsync();
    return status as NotificationPermission;
  } catch (error) {
    if (isUnavailabilityError(error)) return 'denied';
    throw error;
  }
}

// Android 8+ needs a channel before a notification can be shown. Creating it again is harmless.
async function ensureChannel(channelId: string, name: string): Promise<void> {
  if (!notificationsSupported() || Platform.OS !== 'android') return;
  try {
    const module = notifications();
    await module.setNotificationChannelAsync(channelId, {
      name,
      importance: module.AndroidImportance.HIGH,
    });
  } catch (error) {
    if (!isUnavailabilityError(error)) throw error;
  }
}

/** Asks the operating system for permission. On Android 13+ this shows the system prompt. */
export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!notificationsSupported()) return 'denied';
  try {
    await ensureChannel(ANDROID_CHANNEL_ID, 'Medication reminders');
    const { status } = await notifications().requestPermissionsAsync();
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
    const { status } = await notifications().requestPermissionsAsync();
    return status as NotificationPermission;
  } catch (error) {
    if (isUnavailabilityError(error)) return 'denied';
    throw error;
  }
}

export async function ensureAppointmentNotificationChannel(): Promise<void> {
  await ensureChannel(APPOINTMENT_ANDROID_CHANNEL_ID, 'Appointment reminders');
}

export type LocalNotification = {
  /** Chosen by the caller, so scheduling the same reminder again replaces it instead of duplicating it. */
  identifier: string;
  title: string;
  body: string;
  at: Date;
  data?: Record<string, string>;
};

/** Schedules one medication reminder at an exact time and returns its identifier. */
export async function scheduleNotification(notification: LocalNotification): Promise<string> {
  await ensureChannel(ANDROID_CHANNEL_ID, 'Medication reminders');
  const module = notifications();
  return module.scheduleNotificationAsync({
    identifier: notification.identifier,
    content: { title: notification.title, body: notification.body, data: notification.data ?? {} },
    trigger: { type: module.SchedulableTriggerInputTypes.DATE, date: notification.at, channelId: ANDROID_CHANNEL_ID },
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
  const module = notifications();
  return module.scheduleNotificationAsync({
    identifier,
    content: { title, body },
    trigger: { type: module.SchedulableTriggerInputTypes.DATE, date: at, channelId },
  });
}

/** Identifiers of every notification still waiting on this phone (for all modules of the app). */
export async function listScheduledIdentifiers(): Promise<string[]> {
  if (!notificationsSupported()) return [];
  const requests = await notifications().getAllScheduledNotificationsAsync();
  return requests.map((request) => request.identifier);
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
  if (!notificationsSupported()) return null;
  try {
    const module = notifications();
    if (typeof module.getAllScheduledNotificationsAsync !== 'function') return null;
    const requests = await module.getAllScheduledNotificationsAsync();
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
    const module = notifications();
    await Promise.all(ids.map((id) => module.cancelScheduledNotificationAsync(id)));
  } catch (error) {
    if (!isUnavailabilityError(error)) throw error;
  }
}
