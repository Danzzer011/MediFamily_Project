import { useEffect, useRef, useState } from 'react';

import { useSession } from '../../context/SessionContext';
import { todayInTimeZone, zoneLabel } from '../../models/dateTime';
import type { Medication } from '../../models/Medication';
import { medicationRepository } from '../../repositories/medicationRepository';
import { profileRepository } from '../../repositories/profileRepository';
import {
  areProfileRemindersEnabled,
  clearProfileReminders,
  setProfileRemindersEnabled,
  syncProfileReminders,
  type ReminderSyncStatus,
} from '../../services/medicationReminders';
import {
  notificationsSupported,
  notificationsUnavailableReason,
  requestNotificationPermission,
} from '../../services/notificationService';
import { failedState, isAccessLoss, loadedState, type ProfileListState } from '../shared/profileListState';
import { ACTIVE_REFRESH_INTERVAL_MS, useReloadOnFocus } from '../shared/useReloadOnFocus';
import { reconcileAccountMedicationReminders, rebalanceIfLimited, REMINDER_SYNC_ERROR } from './medicationReminderActions';

const PERMISSION_DENIED =
  'Notifications are turned off for MediFamily in your phone’s settings, so no reminders are scheduled. Allow them, then tap “Retry reminders”.';

type MedicationListState = ProfileListState<Medication> & { timeZone: string };

type ReminderState = {
  profileId: string;
  enabled: boolean;
  status: ReminderSyncStatus | null;
  error: string;
};

// ViewModel for a profile's medication list (FR03). It reloads when the page comes back into
// view, when the app returns to the foreground and every 30 seconds while the page is open,
// and each load reconciles this phone's reminders with the saved medications.
export function useMedicationsViewModel(profileId: string) {
  const { account } = useSession();
  const { reloadKey, reload } = useReloadOnFocus({ onForeground: true, pollMs: ACTIVE_REFRESH_INTERVAL_MS });

  const [state, setState] = useState<MedicationListState | null>(null);
  const [reminders, setReminders] = useState<ReminderState | null>(null);
  const [changingReminders, setChangingReminders] = useState(false);
  const busy = useRef(false); // blocks a second tap before React has re-rendered

  const accountId = account?.id;

  useEffect(() => {
    if (reloadKey === 0 || !accountId) return;
    let active = true;
    Promise.all([profileRepository.getProfile(profileId), medicationRepository.listMedications(profileId)])
      .then(async ([profile, loaded]) => {
        if (!active) return;
        setState({ ...loadedState(profileId, profile.name, loaded), timeZone: profile.timeZone });
        try {
          const result = await syncProfileReminders({
            accountId,
            profileId,
            profileName: profile.name,
            timeZone: profile.timeZone,
            medications: loaded,
          });
          // this profile got nothing because other profiles use the whole account budget:
          // rebalance all profiles soonest-first (not on every poll, only when starved)
          if (result.limited && result.pending === 0) await reconcileAccountMedicationReminders(accountId);
          const enabled = await areProfileRemindersEnabled(accountId, profileId);
          if (active) {
            setReminders({
              profileId,
              enabled,
              status: result.status,
              error: result.status === 'permission_denied' ? PERMISSION_DENIED : '',
            });
          }
        } catch {
          // the list is loaded and correct; only this phone's reminders are behind
          if (active) {
            setReminders((previous) => ({
              profileId,
              enabled: previous?.profileId === profileId ? previous.enabled : true,
              status: null,
              error: REMINDER_SYNC_ERROR,
            }));
          }
        }
      })
      .catch((error) => {
        if (!active) return;
        setState((previous) => ({
          timeZone: previous?.profileId === profileId ? previous.timeZone : '',
          ...failedState(previous, profileId, error),
        }));
        // no access any more (deleted, revoked or left): stop this phone's reminders for it
        if (isAccessLoss(error)) clearProfileReminders(accountId, profileId).catch(() => undefined);
      });
    return () => {
      active = false;
    };
  }, [profileId, reloadKey, accountId]);

  // only data loaded for the profile on screen is ever shown
  const current = state?.profileId === profileId ? state : null;
  const reminderState = reminders?.profileId === profileId ? reminders : null;
  const remindersEnabled = reminderState?.enabled ?? false;

  async function applyReminderSetting(turnOn: boolean) {
    if (!accountId || !current) return;
    if (turnOn && (await requestNotificationPermission()) !== 'granted') {
      // keep the setting off: nothing could be delivered anyway
      setReminders({ profileId, enabled: false, status: 'permission_denied', error: PERMISSION_DENIED });
      return;
    }
    await setProfileRemindersEnabled(accountId, profileId, turnOn);
    setReminders({ profileId, enabled: turnOn, status: null, error: '' });
    const result = await syncProfileReminders({
      accountId,
      profileId,
      profileName: current.profileName,
      timeZone: current.timeZone,
      medications: current.items,
    });
    // turning a profile on or off changes how the account budget should be shared
    await rebalanceIfLimited(accountId, result);
    if (!turnOn) await reconcileAccountMedicationReminders(accountId);
    setReminders({ profileId, enabled: turnOn, status: result.status, error: '' });
  }

  async function runReminderAction(action: () => Promise<void>) {
    if (!accountId || busy.current) return;
    busy.current = true;
    setChangingReminders(true);
    try {
      await action();
    } catch {
      setReminders((previous) => ({
        profileId,
        enabled: previous?.profileId === profileId ? previous.enabled : false,
        status: null,
        error: REMINDER_SYNC_ERROR,
      }));
    } finally {
      busy.current = false;
      setChangingReminders(false);
    }
  }

  // Turns reminders on or off for this profile, for this account on this phone only.
  function toggleReminders() {
    return runReminderAction(() => applyReminderSetting(!remindersEnabled));
  }

  // The retry path after a scheduling failure or after allowing notifications in settings.
  function retryReminders() {
    return runReminderAction(async () => {
      if (remindersEnabled) await applyReminderSetting(true);
      else reload();
    });
  }

  const timeZone = current?.timeZone ?? '';
  return {
    profileName: current?.profileName ?? '',
    timeZoneLabel: timeZone ? zoneLabel(timeZone) : '',
    /** Today in the profile's time zone, used to group medications by treatment period. */
    today: timeZone ? todayInTimeZone(timeZone) : undefined,
    medications: current?.items ?? [],
    loading: current === null,
    loadError: current?.loadError ?? '',
    refreshError: current?.refreshError ?? '',
    reload,
    remindersSupported: notificationsSupported(),
    /** 'web' or 'expo_go_android' when reminders cannot be used here. */
    remindersUnavailableReason: notificationsUnavailableReason(),
    remindersEnabled,
    reminderStatus: reminderState?.status ?? null,
    reminderError: reminderState?.error ?? '',
    changingReminders,
    toggleReminders,
    retryReminders,
  };
}
