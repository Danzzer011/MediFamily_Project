import type { IsoDate } from './common';
import { splitTimestamp, toTimestamp, zoneLabel } from './dateTime';
import { treatmentStatus, type Medication } from './Medication';

/**
 * Medication reminder planning (FR03), with no device or storage code so it can be unit-tested.
 *
 * Phones cannot hold an endless repeating reminder that stops on a treatment end date, and
 * iOS documents a limit of 64 pending local notifications per app. So MediFamily schedules
 * one notification per dose for a short rolling window (REMINDER_DAYS_AHEAD) and tops the
 * window up every time reminders are reconciled (app start/resume, list refresh, after a save).
 *
 * - Reminders fall only inside the treatment period, read in the PROFILE's time zone,
 *   so every caregiver is reminded at the profile's clock time wherever their phone is.
 * - A medication with no end date keeps getting reminders, window after window, until it is
 *   removed. No artificial cut-off date is added.
 * - Each notification has a deterministic identifier built from the account, profile,
 *   medication, dose time AND a fingerprint of the text shown. Scheduling the same dose with
 *   the same text reuses the identifier (no duplicates); changing the medication name, the
 *   dosage instructions or the profile name changes the identifier, so reconciliation
 *   replaces the old notification instead of keeping outdated text.
 * - All medication reminders of one account on this phone share ONE budget
 *   (MAX_MEDICATION_REMINDERS), soonest first, leaving room for appointment reminders
 *   (mf-apt:) and other notifications. Other modules' notifications are never touched.
 */

export const REMINDER_DAYS_AHEAD = 7;

/** Account-wide maximum of pending medication reminders on this phone (agreed with the team). */
export const MAX_MEDICATION_REMINDERS = 40;

/** Every medication reminder identifier starts with this; appointment reminders use mf-apt:. */
export const MEDICATION_REMINDER_PREFIX = 'mf-med';

export type PlannedReminder = {
  identifier: string;
  profileId: string;
  medicationId: string;
  fireAt: Date;
  title: string;
  body: string;
  /** Sent with the notification so a tap can be routed later; never records a dose. */
  data: { kind: 'medication-reminder'; accountId: string; profileId: string; medicationId: string };
};

export type ReminderPlanInput = {
  accountId: string;
  profileId: string;
  profileName: string;
  /** IANA time zone of the profile, e.g. "Africa/Cairo". */
  timeZone: string;
  medications: Pick<Medication, 'id' | 'name' | 'dosageInstructions' | 'reminderTimes' | 'treatmentStart' | 'treatmentEnd'>[];
  now: Date;
  daysAhead?: number;
  maxReminders?: number;
};

/** The identifier prefix of all medication reminders of one account and profile on this phone. */
export function profileReminderPrefix(accountId: string, profileId: string): string {
  return `${MEDICATION_REMINDER_PREFIX}:${accountId}:${profileId}:`;
}

/** The identifier prefix of all medication reminders of one account (used on sign-out). */
export function accountReminderPrefix(accountId: string): string {
  return `${MEDICATION_REMINDER_PREFIX}:${accountId}:`;
}

// 2026-11-03T06:00:00.000Z -> "20261103T0600Z": a compact, unique dose key.
function instantKey(instant: Date): string {
  return instant.toISOString().replace(/[-:]/g, '').slice(0, 13) + 'Z';
}

/**
 * A short, stable fingerprint of the notification text (32-bit FNV-1a, base 36).
 * It only has to change when the text changes; it is not a security feature.
 */
export function contentKey(title: string, body: string): string {
  let hash = 0x811c9dc5;
  const text = `${title}\u0000${body}`;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

export function reminderIdentifier(
  accountId: string,
  profileId: string,
  medicationId: string,
  instant: Date,
  content: string,
): string {
  return `${profileReminderPrefix(accountId, profileId)}${medicationId}:${instantKey(instant)}:${content}`;
}

// "2026-12-31" + 1 day -> "2027-01-01" (calendar arithmetic, no time zone involved)
export function addDays(date: IsoDate, days: number): IsoDate {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function soonestFirst(a: PlannedReminder, b: PlannedReminder): number {
  return a.fireAt.getTime() - b.fireAt.getTime() || a.identifier.localeCompare(b.identifier);
}

/**
 * The reminders that should be pending on this phone for one profile, soonest first.
 * Pure: the same input always gives the same identifiers.
 */
export function planMedicationReminders(input: ReminderPlanInput): PlannedReminder[] {
  const { accountId, profileId, profileName, timeZone, medications, now } = input;
  const daysAhead = input.daysAhead ?? REMINDER_DAYS_AHEAD;
  const maxReminders = input.maxReminders ?? MAX_MEDICATION_REMINDERS;
  if (maxReminders <= 0) return [];
  const today = splitTimestamp(now.toISOString(), timeZone).date;
  const zone = zoneLabel(timeZone);

  const byIdentifier = new Map<string, PlannedReminder>();
  // day 0 to daysAhead inclusive, so a dose later "today" and the whole next week are covered
  for (let offset = 0; offset <= daysAhead; offset += 1) {
    const day = addDays(today, offset);
    for (const medication of medications) {
      if (treatmentStatus(medication, day) !== 'active') continue;
      for (const time of medication.reminderTimes) {
        const fireAt = new Date(toTimestamp(day, time, timeZone));
        if (Number.isNaN(fireAt.getTime()) || fireAt.getTime() <= now.getTime()) continue;
        // names the person and the medication; it does not say the dose was taken
        const title = `${profileName}: ${medication.name}`;
        const body = `Due at ${time} (${zone}) · ${medication.dosageInstructions}`;
        const identifier = reminderIdentifier(accountId, profileId, medication.id, fireAt, contentKey(title, body));
        if (byIdentifier.has(identifier)) continue;
        byIdentifier.set(identifier, {
          identifier,
          profileId,
          medicationId: medication.id,
          fireAt,
          title,
          body,
          data: { kind: 'medication-reminder', accountId, profileId, medicationId: medication.id },
        });
      }
    }
  }

  return [...byIdentifier.values()].sort(soonestFirst).slice(0, maxReminders);
}

/**
 * Account-wide allocation: merges the plans of several profiles and keeps the soonest
 * `budget` reminders, so the account never exceeds its share of the phone's limit.
 */
export function allocateReminders(plans: PlannedReminder[][], budget: number): PlannedReminder[] {
  if (budget <= 0) return [];
  return plans.flat().sort(soonestFirst).slice(0, budget);
}

/**
 * How many medication reminders the given profiles may still use, after counting this
 * account's pending medication reminders of OTHER profiles (which stay as they are).
 * Appointment (mf-apt:) and other notifications are not counted against this budget.
 */
export function remainingBudget(args: {
  accountId: string;
  profileIds: string[];
  pending: string[];
  cap?: number;
}): number {
  const cap = args.cap ?? MAX_MEDICATION_REMINDERS;
  const accountPrefix = accountReminderPrefix(args.accountId);
  const included = args.profileIds.map((profileId) => profileReminderPrefix(args.accountId, profileId));
  const othersPending = args.pending.filter(
    (id) => id.startsWith(accountPrefix) && !included.some((prefix) => id.startsWith(prefix)),
  ).length;
  return Math.max(0, cap - othersPending);
}

export type ReminderDiff = {
  /** Identifiers of these profiles' medication reminders that must be cancelled. */
  toCancel: string[];
  /** Planned reminders that are not pending yet and must be scheduled. */
  toSchedule: PlannedReminder[];
};

/**
 * Works out the smallest change from what is pending to what is planned, for one or more
 * profiles of one account.
 * @param pending identifiers the operating system reports as pending (all modules)
 * @param stored identifiers saved under THESE profiles' local reminder settings last time.
 *   They are always this module's own, including older random ids from the Phase 1
 *   prototype, so any of them that is no longer planned is cancelled.
 */
export function diffReminders(args: {
  accountId: string;
  /** One profile id, or several for an account-wide reconciliation. */
  profileId: string | string[];
  pending: string[];
  stored: string[];
  planned: PlannedReminder[];
}): ReminderDiff {
  const profileIds = Array.isArray(args.profileId) ? args.profileId : [args.profileId];
  const prefixes = profileIds.map((profileId) => profileReminderPrefix(args.accountId, profileId));
  const own = (id: string) => prefixes.some((prefix) => id.startsWith(prefix));
  const plannedIds = new Set(args.planned.map((p) => p.identifier));
  const pendingOwn = new Set(args.pending.filter(own));

  const toCancel = [...new Set([...pendingOwn, ...args.stored])].filter((id) => !plannedIds.has(id)).sort();
  // the operating system's list decides what is really pending, so a lost notification is rescheduled
  const toSchedule = args.planned.filter((p) => !pendingOwn.has(p.identifier));
  return { toCancel, toSchedule };
}
