import { toAppError } from '../../models/errors';
import { medicationRepository } from '../../repositories/medicationRepository';
import { profileRepository } from '../../repositories/profileRepository';
import {
  clearProfileReminders,
  ReminderSyncError,
  syncAccountReminders,
  syncProfileReminders,
  type ProfileReminderInput,
  type ReminderSyncResult,
} from '../../services/medicationReminders';
import { loadReminderPreferences, listReminderProfileIds } from '../../services/reminderPreferences';

/**
 * Reminder actions shared by several ViewModels and the root coordinator.
 * They read saved data through the repositories and pass it to the reminder service, so the
 * service itself never talks to the backend.
 */

export const REMINDER_SYNC_ERROR =
  'Your changes are saved, but this phone’s medication reminders could not be fully updated. Tap “Retry reminders”.';

/** Loads the profile and its saved medications, then reconciles this phone's reminders. */
export async function refreshProfileMedicationReminders(accountId: string, profileId: string): Promise<ReminderSyncResult> {
  const [profile, medications] = await Promise.all([
    profileRepository.getProfile(profileId),
    medicationRepository.listMedications(profileId),
  ]);
  return syncProfileReminders({ accountId, profileId, profileName: profile.name, timeZone: profile.timeZone, medications });
}

/**
 * After a successful save or delete: refreshes reminders and returns a warning to show
 * (or '' when everything went well). A reminder failure never turns a saved change into a failure.
 */
export async function refreshAfterSave(accountId: string | undefined, profileId: string): Promise<string> {
  if (!accountId) return '';
  try {
    await rebalanceIfLimited(accountId, await refreshProfileMedicationReminders(accountId, profileId));
    return '';
  } catch (error) {
    if (error instanceof ReminderSyncError) return REMINDER_SYNC_ERROR;
    const appError = toAppError(error);
    if (appError.code === 'not_found' || appError.code === 'not_allowed') {
      await clearProfileReminders(accountId, profileId).catch(() => undefined);
      return '';
    }
    return REMINDER_SYNC_ERROR;
  }
}

/**
 * Reconciles every profile this account has reminder settings for on this phone (app start,
 * sign-in and return to the foreground). Profiles the account can no longer open (deleted,
 * revoked or left) get their reminders cancelled. If the profile list cannot be loaded
 * (e.g. offline), nothing is cancelled: being offline is not a loss of access.
 */
export async function reconcileAccountMedicationReminders(accountId: string): Promise<void> {
  const localProfileIds = await listReminderProfileIds(accountId);
  if (localProfileIds.length === 0) return;

  const accessible = new Set((await profileRepository.listAccessibleProfiles()).map((profile) => profile.id));

  // 1. load every profile that has (or had) reminders on this phone
  const loaded: ProfileReminderInput[] = [];
  for (const profileId of localProfileIds) {
    if (!accessible.has(profileId)) {
      await clearProfileReminders(accountId, profileId);
      continue;
    }
    const preferences = await loadReminderPreferences(accountId, profileId);
    if (!preferences.enabled && Object.keys(preferences.scheduledIds).length === 0) continue;
    try {
      const [profile, medications] = await Promise.all([
        profileRepository.getProfile(profileId),
        medicationRepository.listMedications(profileId),
      ]);
      loaded.push({ profileId, profileName: profile.name, timeZone: profile.timeZone, medications });
    } catch (error) {
      const appError = toAppError(error);
      if (appError.code === 'not_found' || appError.code === 'not_allowed') {
        await clearProfileReminders(accountId, profileId);
      }
      // other failures: this profile's pending reminders are left as they are and still
      // count against the account budget; it is retried on the next foreground or refresh
    }
  }

  // 2. reconcile them together, so the 40-reminder budget is shared soonest-first
  await syncAccountReminders({ accountId, profiles: loaded });
}

/**
 * After a profile's own reconciliation was cut short by the account budget (e.g. reminders
 * were just turned on for a second profile), rebalance the whole account.
 */
export async function rebalanceIfLimited(accountId: string, result: ReminderSyncResult): Promise<void> {
  if (result.limited) await reconcileAccountMedicationReminders(accountId);
}
