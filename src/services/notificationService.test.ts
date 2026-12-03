/**
 * Regression test for the crash Daniel found on 3 Dec 2026: in Expo Go on Android, even
 * importing expo-notifications throws "Cannot find native module 'ExpoTopicSubscriptionModule'".
 * The library is mocked to throw exactly like that, and the platform and Expo Go are simulated.
 * This proves the app no longer loads the library there; it does not replace a phone test.
 */
import { describe, expect, jest, test } from '@jest/globals';

type Service = typeof import('./notificationService');

function loadService(os: 'android' | 'ios', environment: 'storeClient' | 'bare'): { service: Service; loads: () => number } {
  let loadCount = 0;
  let service!: Service;
  jest.isolateModules(() => {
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
    service = require('./notificationService') as Service;
  });
  return { service, loads: () => loadCount };
}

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
