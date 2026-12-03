import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * This phone's medication reminder settings for one account and one profile
 * (data-storage plan §5). They are never shared: each caregiver turns reminders on for
 * themselves (FR03), and they survive app restarts because they are saved on the device.
 */
export type ReminderPreferences = {
  enabled: boolean;
  /** Notification identifiers scheduled on this phone, per medication id, so they can be cancelled. */
  scheduledIds: Record<string, string[]>;
};

const KEY_PREFIX = 'medifamily:reminders:';

function storageKey(accountId: string, profileId: string): string {
  return `${KEY_PREFIX}${accountId}:${profileId}`;
}

function emptyPreferences(): ReminderPreferences {
  return { enabled: false, scheduledIds: {} };
}

export async function loadReminderPreferences(accountId: string, profileId: string): Promise<ReminderPreferences> {
  const saved = await AsyncStorage.getItem(storageKey(accountId, profileId));
  if (!saved) return emptyPreferences();
  try {
    const parsed = JSON.parse(saved) as Partial<ReminderPreferences>;
    const scheduledIds: Record<string, string[]> = {};
    // ignore anything that is not a list of strings, e.g. a corrupted value
    if (parsed.scheduledIds && typeof parsed.scheduledIds === 'object') {
      for (const [medicationId, ids] of Object.entries(parsed.scheduledIds)) {
        if (Array.isArray(ids)) scheduledIds[medicationId] = ids.filter((id): id is string => typeof id === 'string');
      }
    }
    return { enabled: parsed.enabled === true, scheduledIds };
  } catch {
    return emptyPreferences();
  }
}

export async function saveReminderPreferences(
  accountId: string,
  profileId: string,
  preferences: ReminderPreferences,
): Promise<void> {
  await AsyncStorage.setItem(storageKey(accountId, profileId), JSON.stringify(preferences));
}

/** The profiles this account has reminder settings for on this phone. */
export async function listReminderProfileIds(accountId: string): Promise<string[]> {
  const prefix = `${KEY_PREFIX}${accountId}:`;
  const keys = await AsyncStorage.getAllKeys();
  return keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
}
