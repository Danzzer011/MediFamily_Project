import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

export type NotificationPermission = 'granted' | 'denied' | 'undetermined';

const ANDROID_CHANNEL_ID = 'medication-reminders';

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
    loaded.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  }
  return loaded;
}

/** Prepares notifications at app start where supported, so reminders also show while the app is open. */
export function prepareNotifications(): void {
  if (notificationsSupported()) notifications();
}

export async function getNotificationPermission(): Promise<NotificationPermission> {
  if (!notificationsSupported()) return 'denied';
  const { status } = await notifications().getPermissionsAsync();
  return status as NotificationPermission;
}

// Android 8+ needs a channel before a notification can be shown. Creating it again is harmless.
async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const module = notifications();
  await module.setNotificationChannelAsync(ANDROID_CHANNEL_ID, {
    name: 'Medication reminders',
    importance: module.AndroidImportance.HIGH,
  });
}

/** Asks the operating system for permission. On Android 13+ this shows the system prompt. */
export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!notificationsSupported()) return 'denied';
  await ensureAndroidChannel();
  const { status } = await notifications().requestPermissionsAsync();
  return status as NotificationPermission;
}

export type LocalNotification = {
  /** Chosen by the caller, so scheduling the same reminder again replaces it instead of duplicating it. */
  identifier: string;
  title: string;
  body: string;
  at: Date;
  data?: Record<string, string>;
};

/** Schedules one notification at an exact time and returns its identifier. */
export async function scheduleNotification(notification: LocalNotification): Promise<string> {
  await ensureAndroidChannel();
  const module = notifications();
  return module.scheduleNotificationAsync({
    identifier: notification.identifier,
    content: { title: notification.title, body: notification.body, data: notification.data ?? {} },
    trigger: { type: module.SchedulableTriggerInputTypes.DATE, date: notification.at, channelId: ANDROID_CHANNEL_ID },
  });
}

/** Identifiers of every notification still waiting on this phone (for all modules of the app). */
export async function listScheduledIdentifiers(): Promise<string[]> {
  if (!notificationsSupported()) return [];
  const requests = await notifications().getAllScheduledNotificationsAsync();
  return requests.map((request) => request.identifier);
}

export async function cancelNotifications(ids: string[]): Promise<void> {
  if (!notificationsSupported() || ids.length === 0) return;
  const module = notifications();
  await Promise.all(ids.map((id) => module.cancelScheduledNotificationAsync(id)));
}
