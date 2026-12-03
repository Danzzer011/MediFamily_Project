import type { Medication } from '../models/Medication';
import {
  accountReminderPrefix,
  allocateReminders,
  diffReminders,
  planMedicationReminders,
  profileReminderPrefix,
  remainingBudget,
  type PlannedReminder,
} from '../models/reminderPlan';
import {
  cancelNotifications,
  getNotificationPermission,
  listScheduledIdentifiers,
  notificationsSupported,
  scheduleNotification,
} from './notificationService';
import {
  listReminderProfileIds,
  loadReminderPreferences,
  saveReminderPreferences,
  type ReminderPreferences,
} from './reminderPreferences';

/**
 * Keeps this phone's pending medication reminders in line with the saved medications (FR03).
 * The planning rules are in models/reminderPlan.ts; this file only talks to the device.
 * It never changes stock and never records a dose as taken.
 */

// Reminder changes run one at a time, so two quick refreshes cannot race each other.
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task, task);
  queue = result.catch(() => undefined);
  return result;
}

export type ReminderSyncStatus =
  /** Reminders are on and the planned doses are pending on this phone. */
  | 'scheduled'
  /** This account has not turned reminders on for this profile on this phone. */
  | 'disabled'
  /** Reminders are on, but the phone's notification permission is not granted. */
  | 'permission_denied'
  /** Not a phone (web): nothing can be scheduled. */
  | 'unsupported';

export type ReminderSyncResult = {
  status: ReminderSyncStatus;
  scheduled: number;
  cancelled: number;
  /** Number of reminders that should now be pending for this profile. */
  pending: number;
  /**
   * True when the account-wide budget (MAX_MEDICATION_REMINDERS) cut this profile's plan
   * short. The coordinator rebalances all profiles soonest-first at the next reconciliation.
   */
  limited: boolean;
};

/** Saving worked but some reminders could not be scheduled on this phone. */
export class ReminderSyncError extends Error {
  readonly failed: number;
  constructor(failed: number) {
    super(`${failed} reminder(s) could not be scheduled on this phone.`);
    this.name = 'ReminderSyncError';
    this.failed = failed;
  }
}

export type ProfileReminderInput = {
  profileId: string;
  profileName: string;
  timeZone: string;
  medications: Medication[];
};

export type SyncProfileRemindersArgs = ProfileReminderInput & {
  accountId: string;
  now?: Date;
};

function idsByMedication(reminders: PlannedReminder[]): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const reminder of reminders) (result[reminder.medicationId] ??= []).push(reminder.identifier);
  return result;
}

type ProfileState = {
  input: ProfileReminderInput;
  preferences: ReminderPreferences;
  status: ReminderSyncStatus;
  /** Everything this profile would like scheduled, before the account budget is applied. */
  wanted: PlannedReminder[];
};

/**
 * The shared core of the profile and account reconciliations. `profiles` are reconciled
 * together: their wanted reminders compete soonest-first for the budget that remains after
 * this account's OTHER profiles' pending reminders are counted. Nothing outside these
 * profiles' mf-med: prefixes (other profiles, other accounts, mf-apt: appointments) is touched.
 */
async function reconcile(accountId: string, profiles: ProfileReminderInput[], now: Date): Promise<Map<string, ReminderSyncResult>> {
  const permission = await getNotificationPermission();
  const states: ProfileState[] = [];
  for (const input of profiles) {
    const preferences = await loadReminderPreferences(accountId, input.profileId);
    let status: ReminderSyncStatus = 'disabled';
    let wanted: PlannedReminder[] = [];
    if (preferences.enabled) {
      if (permission === 'granted') {
        status = 'scheduled';
        wanted = planMedicationReminders({
          accountId,
          profileId: input.profileId,
          profileName: input.profileName,
          timeZone: input.timeZone,
          medications: input.medications,
          now,
          // everything this profile wants; the account-wide budget is applied below
          maxReminders: Number.MAX_SAFE_INTEGER,
        });
      } else {
        status = 'permission_denied';
      }
    }
    states.push({ input, preferences, status, wanted });
  }

  const profileIds = profiles.map((p) => p.profileId);
  const pending = await listScheduledIdentifiers();
  const budget = remainingBudget({ accountId, profileIds, pending });
  const planned = allocateReminders(
    states.map((s) => s.wanted),
    budget,
  );
  const stored = states.flatMap((s) => Object.values(s.preferences.scheduledIds).flat());
  const { toCancel, toSchedule } = diffReminders({ accountId, profileId: profileIds, pending, stored, planned });

  await cancelNotifications(toCancel);

  const failed = new Set<string>();
  for (const reminder of toSchedule) {
    try {
      await scheduleNotification({
        identifier: reminder.identifier,
        title: reminder.title,
        body: reminder.body,
        at: reminder.fireAt,
        data: reminder.data,
      });
    } catch {
      failed.add(reminder.identifier);
    }
  }

  const results = new Map<string, ReminderSyncResult>();
  for (const state of states) {
    const { profileId } = state.input;
    const mine = planned.filter((r) => r.profileId === profileId);
    const nowPending = mine.filter((r) => !failed.has(r.identifier));
    await saveReminderPreferences(accountId, profileId, { ...state.preferences, scheduledIds: idsByMedication(nowPending) });
    results.set(profileId, {
      status: state.status,
      scheduled: toSchedule.filter((r) => r.profileId === profileId).length,
      cancelled: toCancel.filter((id) => id.startsWith(profileReminderPrefix(accountId, profileId))).length,
      pending: nowPending.length,
      limited: mine.length < state.wanted.length,
    });
  }

  if (failed.size > 0) throw new ReminderSyncError(failed.size);
  return results;
}

/**
 * Reconciles one profile: cancels reminders that are no longer wanted (removed medication,
 * changed schedule or text, ended treatment, reminders turned off, permission withdrawn) and
 * schedules the missing ones, within what is left of the account-wide budget. Running it
 * twice in a row changes nothing the second time.
 * Throws ReminderSyncError if some reminders could not be scheduled; the rest are kept.
 */
export async function syncProfileReminders(args: SyncProfileRemindersArgs): Promise<ReminderSyncResult> {
  if (!notificationsSupported()) return { status: 'unsupported', scheduled: 0, cancelled: 0, pending: 0, limited: false };
  return oneAtATime(async () => {
    const { accountId, now, ...input } = args;
    const results = await reconcile(accountId, [input], now ?? new Date());
    return results.get(input.profileId) as ReminderSyncResult;
  });
}

/**
 * Reconciles all the given profiles of one account together, sharing the account-wide
 * budget soonest-first. Used by the root coordinator (sign-in, return to the foreground)
 * and when a profile's own plan was cut short by the budget.
 */
export async function syncAccountReminders(args: {
  accountId: string;
  profiles: ProfileReminderInput[];
  now?: Date;
}): Promise<Map<string, ReminderSyncResult>> {
  if (!notificationsSupported() || args.profiles.length === 0) return new Map();
  return oneAtATime(() => reconcile(args.accountId, args.profiles, args.now ?? new Date()));
}

/** Turns this account's reminders for a profile on or off on this phone (the setting only). */
export async function setProfileRemindersEnabled(accountId: string, profileId: string, enabled: boolean): Promise<void> {
  return oneAtATime(async () => {
    const preferences = await loadReminderPreferences(accountId, profileId);
    await saveReminderPreferences(accountId, profileId, { ...preferences, enabled });
  });
}

export async function areProfileRemindersEnabled(accountId: string, profileId: string): Promise<boolean> {
  return (await loadReminderPreferences(accountId, profileId)).enabled;
}

/**
 * Cancels a profile's pending medication reminders on this phone and turns them off, e.g.
 * after the profile is deleted or this account loses access to it (FR09). Other profiles,
 * other accounts and other modules' notifications are not touched.
 */
export async function clearProfileReminders(accountId: string, profileId: string): Promise<void> {
  return oneAtATime(async () => {
    const preferences = await loadReminderPreferences(accountId, profileId);
    const prefix = profileReminderPrefix(accountId, profileId);
    const pending = notificationsSupported() ? (await listScheduledIdentifiers()).filter((id) => id.startsWith(prefix)) : [];
    await cancelNotifications([...new Set([...pending, ...Object.values(preferences.scheduledIds).flat()])]);
    await saveReminderPreferences(accountId, profileId, { enabled: false, scheduledIds: {} });
  });
}

/**
 * On sign-out: cancels every pending medication reminder of that account on this phone,
 * so a signed-out person's health reminders stop appearing. The on/off setting is kept, so
 * the reminders come back after the same account signs in again and they are reconciled.
 */
export async function cancelAccountReminders(accountId: string): Promise<void> {
  return oneAtATime(async () => {
    const prefix = accountReminderPrefix(accountId);
    const pending = notificationsSupported() ? (await listScheduledIdentifiers()).filter((id) => id.startsWith(prefix)) : [];
    const stored: string[] = [];
    for (const profileId of await listReminderProfileIds(accountId)) {
      const preferences = await loadReminderPreferences(accountId, profileId);
      stored.push(...Object.values(preferences.scheduledIds).flat());
      await saveReminderPreferences(accountId, profileId, { enabled: preferences.enabled, scheduledIds: {} });
    }
    await cancelNotifications([...new Set([...pending, ...stored])]);
  });
}
