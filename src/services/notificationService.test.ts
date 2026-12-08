/**
 * Regression test for the crash Daniel found on 3 Dec 2026: in Expo Go on Android, even
 * importing expo-notifications throws "Cannot find native module 'ExpoTopicSubscriptionModule'".
 * The library is mocked to throw exactly like that, and the platform and Expo Go are simulated.
 * This proves the app no longer loads the library there; it does not replace a phone test.
 */
import { beforeEach, describe, expect, it, jest, test } from '@jest/globals';

type Service = typeof import('./notificationService');

function loadService(os: 'android' | 'ios', environment: 'storeClient' | 'bare'): { service: Service; loads: () => number } {
  let loadCount = 0;
  jest.resetModules();
  jest.doMock('react-native', () => ({ Platform: { OS: os } }));
  jest.doMock('expo-constants', () => ({
    __esModule: true,
    default: { executionEnvironment: environment },
    ExecutionEnvironment: { Bare: 'bare', Standalone: 'standalone', StoreClient: 'storeClient' },
  }));
  jest.doMock('expo-notifications', () => {
    loadCount += 1;
    if (os === 'android' && environment === 'storeClient') {
      throw new Error("Cannot find native module 'ExpoTopicSubscriptionModule'");
    }
    return {
      setNotificationHandler: jest.fn(),
      getPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
      getAllScheduledNotificationsAsync: jest.fn(async () => []),
    };
  });
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const service = require('./notificationService') as Service;
  return { service, loads: () => loadCount };
}

type NotificationServiceModule = typeof import('./notificationService');

describe('notificationService prefix & unavailability handling', () => {
  beforeEach(() => {
    jest.resetModules();
    // Not Expo Go: in Expo Go on Android the service never loads expo-notifications (tested below).
    jest.doMock('expo-constants', () => ({
      __esModule: true,
      default: { executionEnvironment: 'bare' },
      ExecutionEnvironment: { Bare: 'bare', Standalone: 'standalone', StoreClient: 'storeClient' },
    }));
  });

  it('treats web as unsupported and returns null for prefix listing', async () => {
    jest.doMock('react-native', () => ({ Platform: { OS: 'web' } }));
    jest.doMock('expo-notifications', () => ({
      setNotificationHandler: jest.fn(),
      SchedulableTriggerInputTypes: { DATE: 'date' },
      AndroidImportance: { HIGH: 4 },
    }));

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const service = require('./notificationService') as NotificationServiceModule;
    expect(service.notificationsSupported()).toBe(false);
    await expect(service.getNotificationPermission()).resolves.toBe('denied');
    await expect(service.requestAppointmentNotificationPermission()).resolves.toBe('denied');
    await expect(service.getScheduledNotificationsByPrefix('mf-apt:')).resolves.toBeNull();
  });

  it('filters scheduled notifications by mf-apt: prefix and leaves medication IDs untouched', async () => {
    const cancelMock = jest.fn(async () => undefined);
    const scheduleMock = jest.fn(async () => 'mf-apt:a:p:1:60');
    jest.doMock('react-native', () => ({ Platform: { OS: 'android' } }));
    jest.doMock('expo-notifications', () => ({
      setNotificationHandler: jest.fn(),
      setNotificationChannelAsync: jest.fn(async () => undefined),
      getPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
      requestPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
      scheduleNotificationAsync: scheduleMock,
      cancelScheduledNotificationAsync: cancelMock,
      getAllScheduledNotificationsAsync: jest.fn(async () => [
        {
          identifier: 'med-random-uuid',
          content: { title: 'Med', body: 'Dose' },
          trigger: { type: 'date', value: 1700000000000 },
        },
        {
          identifier: 'mf-apt:a:p:1:60',
          content: { title: 'Father: Dr. Hany', body: 'In 1 hour' },
          trigger: { type: 'date', value: 1700003600000 },
        },
      ]),
      SchedulableTriggerInputTypes: { DATE: 'date' },
      AndroidImportance: { HIGH: 4 },
    }));

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const service = require('./notificationService') as NotificationServiceModule;
    expect(service.notificationsSupported()).toBe(true);
    const listed = await service.getScheduledNotificationsByPrefix('mf-apt:');
    expect(listed).toEqual([
      {
        identifier: 'mf-apt:a:p:1:60',
        title: 'Father: Dr. Hany',
        body: 'In 1 hour',
        triggerTimestampMs: 1700003600000,
      },
    ]);

    const at = new Date('2026-12-10T09:00:00.000Z');
    await service.scheduleIdentifiedNotification('mf-apt:a:p:1:60', 'Father: Dr. Hany', 'In 1 hour', at);
    expect(scheduleMock).toHaveBeenCalledWith({
      identifier: 'mf-apt:a:p:1:60',
      content: { title: 'Father: Dr. Hany', body: 'In 1 hour' },
      trigger: { type: 'date', date: at, channelId: service.APPOINTMENT_ANDROID_CHANNEL_ID },
    });
  });

  it('handles UnavailabilityError safely in unsupported Expo runtimes', async () => {
    const unavailable = Object.assign(new Error('Module not available'), { name: 'UnavailabilityError' });
    jest.doMock('react-native', () => ({ Platform: { OS: 'ios' } }));
    jest.doMock('expo-notifications', () => ({
      setNotificationHandler: jest.fn(),
      getPermissionsAsync: jest.fn(async () => {
        throw unavailable;
      }),
      requestPermissionsAsync: jest.fn(async () => {
        throw unavailable;
      }),
      getAllScheduledNotificationsAsync: jest.fn(async () => {
        throw unavailable;
      }),
      scheduleNotificationAsync: jest.fn(),
      cancelScheduledNotificationAsync: jest.fn(async () => {
        throw unavailable;
      }),
      SchedulableTriggerInputTypes: { DATE: 'date' },
      AndroidImportance: { HIGH: 4 },
    }));

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const service = require('./notificationService') as NotificationServiceModule;
    await expect(service.getNotificationPermission()).resolves.toBe('denied');
    await expect(service.requestAppointmentNotificationPermission()).resolves.toBe('denied');
    await expect(service.getScheduledNotificationsByPrefix('mf-apt:')).resolves.toBeNull();
    await expect(service.cancelNotifications(['mf-apt:1'])).resolves.toBeUndefined();
  });
});

describe('notification support (Expo Go on Android)', () => {
  test('in Expo Go on Android, reminders are reported as unavailable and the library is never loaded', async () => {
    const { service, loads } = loadService('android', 'storeClient');
    expect(service.notificationsUnavailableReason()).toBe('expo_go_android');
    expect(service.notificationsSupported()).toBe(false);
    expect(() => service.prepareNotifications()).not.toThrow();
    await expect(service.getNotificationPermission()).resolves.toBe('denied');
    await expect(service.listScheduledIdentifiers()).resolves.toEqual([]);
    await expect(service.cancelNotifications(['mf-med:a:b:c'])).resolves.toBeUndefined();
    expect(loads()).toBe(0);
  });

  test('in an Android development build, the library is loaded on first use', async () => {
    const { service, loads } = loadService('android', 'bare');
    expect(service.notificationsSupported()).toBe(true);
    expect(loads()).toBe(0); // importing the service alone does not load it
    await expect(service.getNotificationPermission()).resolves.toBe('granted');
    expect(loads()).toBe(1);
  });

  test('on iOS, notifications stay supported', () => {
    const { service } = loadService('ios', 'storeClient');
    expect(service.notificationsUnavailableReason()).toBeNull();
  });
});
