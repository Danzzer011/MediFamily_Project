import { beforeEach, describe, expect, it, jest } from '@jest/globals';

type NotificationServiceModule = typeof import('./notificationService');

describe('notificationService prefix & unavailability handling', () => {
  beforeEach(() => {
    jest.resetModules();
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
