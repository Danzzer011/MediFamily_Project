import { useMedicationReminderCoordinator } from '../viewmodels/medications/useMedicationReminderCoordinator';

// Renders nothing. Mounted once under the session provider (app/_layout.tsx) to keep this
// phone's medication reminders reconciled while the app runs (FR03, FR09).
export default function MedicationReminderCoordinator() {
  useMedicationReminderCoordinator();
  return null;
}
