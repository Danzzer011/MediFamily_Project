import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { useSession } from '../../context/SessionContext';
import { cancelAccountReminders } from '../../services/medicationReminders';
import { prepareNotifications } from '../../services/notificationService';
import { reconcileAccountMedicationReminders } from './medicationReminderActions';

/**
 * Root-level reminder coordinator (architecture plan §6), so medication reminders do not
 * depend on the Medications page being open:
 * - on sign-in and every return to the foreground, reconciles all this account's profiles
 *   (new/changed/removed medications, ended treatments, lost access);
 * - on sign-out or switching account, cancels the previous account's pending reminders.
 * It only reads the shared session; it does not change it.
 */
export function useMedicationReminderCoordinator(): void {
  const { account } = useSession();
  const accountId = account?.id ?? null;
  const previousAccountId = useRef<string | null>(null);

  // load the notification library once at start (only where it is supported)
  useEffect(() => {
    try {
      prepareNotifications();
    } catch {
      // reminders then report their own error on the Medications page
    }
  }, []);

  useEffect(() => {
    const previous = previousAccountId.current;
    previousAccountId.current = accountId;
    if (previous && previous !== accountId) {
      cancelAccountReminders(previous).catch(() => undefined);
    }
    if (!accountId) return;

    const reconcile = () => {
      reconcileAccountMedicationReminders(accountId).catch(() => undefined);
    };
    reconcile();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') reconcile();
    });
    return () => subscription.remove();
  }, [accountId]);
}
