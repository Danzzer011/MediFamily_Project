import { usePathname } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { useSession } from '../context/SessionContext';
import { appointmentRepository } from '../repositories/appointmentRepository';
import { profileRepository } from '../repositories/profileRepository';
import {
  getAppointmentReminderSettings,
  handleAppointmentReminderAccountChange,
  hasActiveAppointmentReminders,
  reconcileAccountAppointmentReminders,
  type AppointmentProfileContext,
} from '../services/appointmentReminders';

const ACTIVE_REFRESH_INTERVAL_MS = 30_000;

/**
 * Reconciles device-local appointment notifications (`mf-apt:`) when the signed-in account
 * changes/logs out, when the app returns to the foreground, on navigation transitions,
 * and periodically while active.
 */
export default function AppointmentReminderCoordinator() {
  const { account } = useSession();
  const pathname = usePathname();
  const accountId = account?.id ?? null;
  const reconcilingRef = useRef(false);

  const reconcileIfActive = useCallback(async (currentAccountId: string) => {
    if (reconcilingRef.current) return;
    reconcilingRef.current = true;
    try {
      if (!(await hasActiveAppointmentReminders(currentAccountId))) return;
      const summaries = await profileRepository.listAccessibleProfiles();
      const contexts: AppointmentProfileContext[] = [];
      for (const summary of summaries) {
        const settings = await getAppointmentReminderSettings(currentAccountId, summary.id);
        if (!settings.enabled) {
          contexts.push({ id: summary.id, name: summary.name, timeZone: 'UTC' });
          continue;
        }
        try {
          const fullProfile = await profileRepository.getProfile(summary.id);
          contexts.push({ id: fullProfile.id, name: fullProfile.name, timeZone: fullProfile.timeZone });
        } catch {
          // If the profile vanished between listing and fetching, omit it so its reminders get cleared.
        }
      }
      await reconcileAccountAppointmentReminders(currentAccountId, contexts, (profileId) =>
        appointmentRepository.list(profileId),
      );
    } catch {
      // Reconciliation runs in the background; transient offline or auth errors must not crash the UI.
    } finally {
      reconcilingRef.current = false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await handleAppointmentReminderAccountChange(accountId).catch(() => undefined);
      if (!cancelled && accountId) {
        await reconcileIfActive(accountId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, reconcileIfActive]);

  useEffect(() => {
    if (!accountId) return;
    void reconcileIfActive(accountId);
  }, [accountId, pathname, reconcileIfActive]);

  useEffect(() => {
    if (!accountId) return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void reconcileIfActive(accountId);
      }
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') {
        void reconcileIfActive(accountId);
      }
    }, ACTIVE_REFRESH_INTERVAL_MS);

    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, [accountId, reconcileIfActive]);

  return null;
}
