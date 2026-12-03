# Demo checklist and team delivery checklist

## 1. Mazen's live demo (works today with demo data)

Run:

```
npm install
npx expo start
```

Then press `a` (Android emulator or device), `i` (iOS), or `w` (web; there are no notifications or camera on web).
Sign in with a synthetic seed account from `src/repositories/demo/demoDatabase.ts` (e.g. `daniel@demo.medifamily`).

1. **Medications**: open "Demo Father" → Medications. Point out the person, profile time zone, times, dates and refill line.
2. **Validation**: Add medication → name of spaces, `8:00` twice, end date before start → Save → field errors appear, nothing is saved.
3. **Create**: fill valid values with **no end date** → saved → listed under "Taking now" as "no end date".
4. **Stock**: open Metformin → Update medicine stock → try `-5` (rejected) → `20` → the refill alert clears (threshold 14). Then `12` → the alert comes back. Show that − is disabled at 0 and on a blank field.
5. **Not recorded**: clear all three stock fields → Save → confirm → the list shows "Stock: Not recorded".
6. **Prescription**: Add prescription → two medicines → link one to Metformin → attach a PDF or link an existing medical document → save.
7. **Create schedule from prescription**: on the details page → "Create medication schedule" → name and instructions pre-filled, times and start date empty (no guessing).
8. **Delete prescription**: confirm → the prescription is gone; Medications still lists the schedule, and Medical documents still lists the file.
9. **Stale edit**: open the same medication in two places (or edit, then change stock elsewhere and keep unsaved edits) → Save → "changed after you opened it" + "Load latest" (your typed input is kept).
10. **Reminders (phone only)**: turn on "Reminders on this phone" → allow notifications → add a medication with a time 2 minutes from now → wait for the notification (names the person and medication). Turn reminders off → no more notifications.
11. **Tests**: `npm test` → 108 passing.

## 2. Manual verification still to do (mark verified only after running)

| # | Check | Steps | Verified? |
|---|---|---|---|
| 1 | Restart persistence | After Supabase: add a medication, close the app fully, reopen → still there | Not yet (blocked) |
| 2 | Shared access | Account A and member B: B edits stock → A sees it within 30 s or on refresh; A's old form is rejected as stale | Not yet (blocked) |
| 3 | Pending invitation has no access | Invite C, don't accept → C cannot read the medications (RLS) | Not yet (blocked) |
| 4 | Real-device reminders | Android development build / iOS device: permission prompt, delivery, title shows person + medicine, deleted medication → no further notifications, sign out → none | Not yet (no device) |
| 5 | Permission denied | Deny notifications → the app shows the settings message and "Retry reminders" | Not yet (no device) |
| 6 | Attachments | Camera photo and PDF on a phone → stored once in Medical documents; unlink keeps the document; deleting the document shows "attached document was deleted" | Not yet (device + Mohab's storage) |
| 7 | Offline | Airplane mode → save → clear "internet required" error, input kept, no fake success | Not yet (needs the real adapter) |

Note (corrected 3 Dec): **Expo Go on Android cannot run `expo-notifications`** (Daniel saw a crash; the app now shows "Reminders are not available in Expo Go on Android" instead). Test reminders on an **Android development build** or an **iOS device**. On Expo Go Android, check only that Medications opens and shows that message.

## 3. Team delivery checklist (Phase 2)

| Deliverable | Owner(s) | Status in this branch |
|---|---|---|
| Amended Phase 1 report (requirements, use case/activity, MVVM justification, UI, ERD/storage) | All | Mazen's replacement sections ready in `phase1-amendments.md`; others pending |
| §6.4 prescription-deletion correction | Mazen | Written (`phase1-amendments.md` §1.1) |
| MVVM preserved, no monolith | All | Kept for FR03/FR04/FR06 |
| Persistent storage (cloud) | Daniel foundation + all | **Not done**: waiting on Daniel |
| Validation, events, exceptions, clear messages | All | Done for Mazen's module |
| One Google API (Calendar) | Mohab | Not seen in the repo |
| One device feature | Mohab (camera) / Mazen (notifications) | Code present; device verification pending |
| ≥3 unit tests + results report | All (team target ≥1 each) | Mazen: 5 test files / 94 tests + `test-results.md` |
| AI engineering log (each member) | All | Mazen's started: `ai-engineering-log.md` (student review pending) |
| Contribution table on page 1, signed forms, honesty statement | All | Not handled here |
| Live demo rehearsal | All | Use §1 above |
| FR10 approval | Saged / instructor | Not confirmed |
