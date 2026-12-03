import { describe, expect, test } from '@jest/globals';

import {
  allocateReminders,
  contentKey,
  diffReminders,
  MAX_MEDICATION_REMINDERS,
  planMedicationReminders,
  remainingBudget,
  reminderIdentifier,
  type ReminderPlanInput,
} from './reminderPlan';

// Synthetic data. Asia/Tokyo is used because it has no daylight saving time (UTC+9 all year),
// so the expected instants are easy to check by hand. The device's own time zone is irrelevant.
const TOKYO = 'Asia/Tokyo';
const NOW = new Date('2026-11-02T00:00:00Z'); // 09:00 on 2 Nov in Tokyo

const medA = {
  id: 'med-a',
  name: 'Synthetic Med A',
  dosageInstructions: '1 tablet',
  reminderTimes: ['08:00', '20:00'],
  treatmentStart: '2026-11-01',
  treatmentEnd: '2026-11-03',
};

function plan(overrides: Partial<ReminderPlanInput> = {}) {
  return planMedicationReminders({
    accountId: 'acc-1',
    profileId: 'prof-1',
    profileName: 'Test Person',
    timeZone: TOKYO,
    medications: [medA],
    now: NOW,
    ...overrides,
  });
}

describe('FR03 reminder planning', () => {
  test('only doses inside the treatment period and after "now", read in the profile time zone', () => {
    // 2 Nov 08:00 Tokyo has already passed; 3 Nov is the last treatment day
    expect(plan().map((r) => r.fireAt.toISOString())).toEqual([
      '2026-11-02T11:00:00.000Z', // 2 Nov 20:00 Tokyo
      '2026-11-02T23:00:00.000Z', // 3 Nov 08:00 Tokyo
      '2026-11-03T11:00:00.000Z', // 3 Nov 20:00 Tokyo (end date is inclusive)
    ]);
  });

  test('a treatment that has not started yet starts on its start date, not before', () => {
    const later = { ...medA, treatmentStart: '2026-11-05', treatmentEnd: null };
    const first = plan({ medications: [later] })[0];
    expect(first.fireAt.toISOString()).toBe('2026-11-04T23:00:00.000Z'); // 5 Nov 08:00 Tokyo
  });

  test('an ended treatment gets no reminders', () => {
    expect(plan({ medications: [{ ...medA, treatmentEnd: '2026-11-01' }] })).toEqual([]);
  });

  test('a treatment without an end date continues through the whole window and again in the next window', () => {
    const openEnded = { ...medA, treatmentEnd: null };
    const thisWeek = plan({ medications: [openEnded], daysAhead: 7 });
    expect(thisWeek).toHaveLength(15); // 1 dose left today + 2 a day for the next 7 days
    expect(thisWeek[thisWeek.length - 1].fireAt.toISOString()).toBe('2026-11-09T11:00:00.000Z');
    // a month later the same medication is still reminded: no hidden cut-off date
    const nextMonth = plan({ medications: [openEnded], now: new Date('2026-12-02T00:00:00Z') });
    expect(nextMonth.length).toBeGreaterThan(0);
  });

  test('identifiers are deterministic and name the account, profile, medication and dose', () => {
    const first = plan();
    const second = plan();
    expect(second.map((r) => r.identifier)).toEqual(first.map((r) => r.identifier));
    expect(new Set(first.map((r) => r.identifier)).size).toBe(first.length);
    expect(first[0].identifier).toBe(
      reminderIdentifier('acc-1', 'prof-1', 'med-a', new Date('2026-11-02T11:00:00Z'), contentKey(first[0].title, first[0].body)),
    );
    expect(first[0].identifier.startsWith('mf-med:acc-1:prof-1:med-a:')).toBe(true);
  });

  test('a reminder names the person and the medication, and does not claim the dose was taken', () => {
    const [reminder] = plan();
    expect(reminder.title).toBe('Test Person: Synthetic Med A');
    expect(reminder.body).toContain('20:00');
    expect(reminder.body.toLowerCase()).not.toContain('taken');
  });

  test('a plan can be capped (phones limit pending notifications)', () => {
    const many = { ...medA, reminderTimes: ['06:00', '09:00', '12:00', '15:00', '18:00', '21:00'], treatmentEnd: null };
    expect(plan({ medications: [many], maxReminders: 10 })).toHaveLength(10);
  });
});

describe('FR03 reminder reconciliation (diffReminders)', () => {
  const planned = plan();
  const ids = planned.map((r) => r.identifier);
  // Mohab's appointment reminders will use the mf-apt: prefix
  const appointmentReminder = 'mf-apt:acc-1:prof-1:appt-9';
  const otherProfile = 'mf-med:acc-1:prof-2:med-z:20261102T1100Z';

  test('refreshing when everything is already pending schedules nothing again (no duplicates)', () => {
    const diff = diffReminders({ accountId: 'acc-1', profileId: 'prof-1', pending: ids, stored: ids, planned });
    expect(diff).toEqual({ toCancel: [], toSchedule: [] });
  });

  test('a reminder the phone lost is scheduled again, the rest are kept', () => {
    const diff = diffReminders({ accountId: 'acc-1', profileId: 'prof-1', pending: ids.slice(1), stored: ids, planned });
    expect(diff.toSchedule.map((r) => r.identifier)).toEqual([ids[0]]);
    expect(diff.toCancel).toEqual([]);
  });

  test('after a medication is deleted, only its reminders are cancelled', () => {
    const medB = { ...medA, id: 'med-b', name: 'Synthetic Med B' };
    const before = plan({ medications: [medA, medB] }).map((r) => r.identifier);
    const after = plan({ medications: [medA] }); // med-b was deleted
    const diff = diffReminders({ accountId: 'acc-1', profileId: 'prof-1', pending: before, stored: before, planned: after });
    expect(diff.toSchedule).toEqual([]);
    expect(diff.toCancel.length).toBeGreaterThan(0);
    expect(diff.toCancel.every((id) => id.includes(':med-b:'))).toBe(true);
  });

  test('turning reminders off cancels this profile’s medication reminders but never other modules or profiles', () => {
    const pending = [...ids, appointmentReminder, otherProfile];
    const diff = diffReminders({ accountId: 'acc-1', profileId: 'prof-1', pending, stored: ids, planned: [] });
    expect(diff.toCancel).toEqual([...ids].sort());
    expect(diff.toCancel).not.toContain(appointmentReminder);
    expect(diff.toCancel).not.toContain(otherProfile);
  });

  test('older ids stored for this profile (e.g. from the Phase 1 prototype) are cancelled too', () => {
    const diff = diffReminders({ accountId: 'acc-1', profileId: 'prof-1', pending: [], stored: ['legacy-random-id'], planned: [] });
    expect(diff.toCancel).toEqual(['legacy-random-id']);
  });
});

describe('FR03 regression: notification text changes with the same dose time', () => {
  const before = plan();
  const ids = before.map((r) => r.identifier);

  test.each([
    ['the medication name', { medications: [{ ...medA, name: 'Synthetic Med A (renamed)' }] }, 'title'],
    ['the dosage instructions', { medications: [{ ...medA, dosageInstructions: '2 tablets' }] }, 'body'],
    ['the profile name', { profileName: 'Renamed Person' }, 'title'],
  ] as [string, Partial<ReminderPlanInput>, 'title' | 'body'][])(
    'changing %s gives new identifiers, so the old notifications are replaced',
    (_label, change, field) => {
      const after = plan(change);
      // same doses at the same times...
      expect(after.map((r) => r.fireAt.toISOString())).toEqual(before.map((r) => r.fireAt.toISOString()));
      // ...but different text and different identifiers
      expect(after[0][field]).not.toBe(before[0][field]);
      expect(after.every((r, i) => r.identifier !== ids[i])).toBe(true);
      const diff = diffReminders({ accountId: 'acc-1', profileId: 'prof-1', pending: ids, stored: ids, planned: after });
      expect(diff.toCancel).toEqual([...ids].sort());
      expect(diff.toSchedule.map((r) => r.identifier)).toEqual(after.map((r) => r.identifier));
    },
  );

  test('unchanged text keeps the same identifiers, so nothing is rescheduled', () => {
    const diff = diffReminders({ accountId: 'acc-1', profileId: 'prof-1', pending: ids, stored: ids, planned: plan() });
    expect(diff).toEqual({ toCancel: [], toSchedule: [] });
  });
});

describe('FR03 account-wide allocation (max 40 medication reminders)', () => {
  const busy = { ...medA, reminderTimes: ['06:00', '10:00', '14:00', '18:00', '22:00'], treatmentEnd: null };
  const profileA = plan({ profileId: 'prof-a', medications: [busy] });
  const profileB = plan({ profileId: 'prof-b', medications: [{ ...busy, id: 'med-b', reminderTimes: ['07:00', '19:00'] }] });

  test('the default budget is 40', () => {
    expect(MAX_MEDICATION_REMINDERS).toBe(40);
  });

  test('profiles share the budget soonest-first and never exceed it', () => {
    const allocated = allocateReminders([profileA, profileB], 40);
    expect(allocated).toHaveLength(40);
    expect(allocated.some((r) => r.profileId === 'prof-a')).toBe(true);
    expect(allocated.some((r) => r.profileId === 'prof-b')).toBe(true);
    const times = allocated.map((r) => r.fireAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    // everything left out is later than everything kept
    const lastKept = times[times.length - 1];
    const leftOut = [...profileA, ...profileB].filter((r) => !allocated.includes(r));
    expect(leftOut.every((r) => r.fireAt.getTime() >= lastKept)).toBe(true);
  });

  test('the remaining budget counts only this account’s mf-med: reminders of other profiles', () => {
    const pending = [
      ...Array.from({ length: 15 }, (_, i) => `mf-med:acc-1:prof-other:med-x:dose-${i}:k`),
      ...Array.from({ length: 5 }, (_, i) => `mf-med:acc-1:prof-a:med-a:dose-${i}:k`), // the profile itself: not counted
      ...Array.from({ length: 20 }, (_, i) => `mf-apt:acc-1:prof-a:appt-${i}`), // appointments: not counted
      'mf-med:acc-2:prof-a:med-a:20261101T0000Z:k', // another account: not counted
    ];
    expect(remainingBudget({ accountId: 'acc-1', profileIds: ['prof-a'], pending })).toBe(25);
    expect(remainingBudget({ accountId: 'acc-1', profileIds: ['prof-a', 'prof-other'], pending })).toBe(40);
  });

  test('a profile with no budget left plans nothing', () => {
    expect(plan({ maxReminders: 0 })).toEqual([]);
  });
});
