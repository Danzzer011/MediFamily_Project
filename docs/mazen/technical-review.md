# Technical review: Mazen's medication module (pre-Supabase)

Prepared 2 Dec 2026 for Mohab's review request. Nothing was committed, pushed, reset, rebased, merged or installed while preparing it.

## 1. Repository state

| Item | Value |
|---|---|
| Repository | `github.com/Danzzer011/MediFamily_Project` (remote `origin`) |
| Local branch | `mazen/medications` |
| Local HEAD | `069aabd` "Redesign screens in the Ledger style…" (author Mazen Moataz) |
| `origin/main` (after `git fetch`) | `aaf6035`, same commit message |
| `origin/mazen/medications` | `aaf6035` |
| Working tree | 27 modified tracked files + 13 new source files + `docs/mazen/` (7 docs). Nothing staged, nothing committed. |

## 2. Difference from the latest `origin/main`

`git fetch` reported a **forced update** on every remote branch (`main`, `mazen/medications`, `daniel`, `member-c`), so someone rewrote the history on GitHub.

- `git rev-list --left-right --count HEAD...origin/main` gives 37 / 34. This is only because the commit hashes changed. No new work was added.
- **Content check:** `git diff HEAD origin/main` differs **only in `.gitignore`**: the rewritten history removed these 5 lines:
  ```
  # local AI coding-tool configuration (not part of the app)
  .claude/
  AGENTS.md
  CLAUDE.md
  ```
- One commit in the old history had a `Co-Authored-By: Claude …` trailer; the rewritten history has none.

**Consequence for this branch:** the local branch still sits on the **old** history. When Mazen is ready to commit (with approval), the work should be placed on top of the new `origin/mazen/medications` (`aaf6035`), not pushed on the old base. Otherwise the old history would come back. The patch below **applies cleanly to both** `069aabd` and `aaf6035` (checked with `git apply --cached --check` on a temporary index). Also, `.claude/` is no longer ignored upstream, so local tool folders must not be committed by accident.

## 3. Files

**Modified (27):** `src/app/_layout.tsx`, `src/app/(app)/profiles/[profileId]/medications/[medicationId]/stock.tsx`, `src/models/{Medication,Prescription,dateTime,validation}.ts`, `src/repositories/prescriptionRepository.ts`, `src/repositories/demo/{demoMedicationRepository,demoPrescriptionRepository}.ts`, `src/services/{medicationReminders,notificationService,reminderPreferences}.ts`, `src/viewmodels/medications/{useMedicationFormViewModel,useMedicationsViewModel}.ts`, `src/viewmodels/prescriptions/{usePrescriptionDetailsViewModel,usePrescriptionFormViewModel,usePrescriptionsViewModel}.ts`, `src/viewmodels/shared/useReloadOnFocus.ts`, `src/viewmodels/stock/{useStockFormViewModel,useStockViewModel}.ts`, `src/views/medications/{MedicationFormScreen,MedicationListScreen}.tsx`, `src/views/prescriptions/{PrescriptionDetailsScreen,PrescriptionFormScreen,PrescriptionListScreen}.tsx`, `src/views/stock/{StockFormScreen,StockScreen}.tsx`.

**New source (13):** `src/components/MedicationReminderCoordinator.tsx`, `src/models/{medicationValidation,prescriptionValidation,reminderPlan,stock}.ts`, `src/models/{medicationValidation,reminderPlan,stock}.test.ts`, `src/repositories/demo/mazenRepositoryContract.test.ts`, `src/services/medicationReminders.test.ts`, `src/viewmodels/medications/{medicationReminderActions,useMedicationReminderCoordinator}.ts`, `src/viewmodels/shared/profileListState.ts`.

**New docs (7):** everything in `docs/mazen/`.

## 4. Shared-file review

| File | Change | Who else uses it | Risk |
|---|---|---|---|
| `src/app/_layout.tsx` | +2 lines: mounts `<MedicationReminderCoordinator />` inside `SessionProvider`, outside `SelectedProfileProvider` | Everyone (root) | Low. It renders `null` and only reads `useSession()`. On sign-in/foreground it calls `profileRepository.listAccessibleProfiles()` **only if this phone has medication-reminder settings for the account**. Such a record is saved the first time the Medications page reconciles reminders, even with reminders off, so this is one extra list call per sign-in/foreground for users who have opened Medications. After that, it loads medications only for profiles with reminders on or still-pending ids. |
| `src/viewmodels/shared/useReloadOnFocus.ts` | Optional `{ onForeground?, pollMs? }`; exports `ACTIVE_REFRESH_INTERVAL_MS = 30000` | Appointments, documents, measurements, health info, profiles, profile details, sharing (all call it **with no arguments**) | Low. With no arguments the behaviour is identical: reload on focus, no listener, no timer. The focus callback deps changed from `[]` to `[onForeground, pollMs]`, which are constant (`false`, `undefined`) for the existing callers. The timer is cleared when the page loses focus. |
| `src/models/dateTime.ts` | +`todayInTimeZone(timeZone, now?)` | Appointments, measurements, documents, profile details (other functions) | None. Purely additive; no existing function changed. |
| `src/models/validation.ts` | `validateTreatmentStart/End`: real date + 1900–2100 range; `validateVisitDate`: ≥ 1900; +`validatePrescribedMedicine` and 3 limits | Changed functions are used **only** by Mazen's module (checked with grep). Mohab uses `validateDoctorName`, which is unchanged; Daniel uses email/password/profile validators, unchanged. | Low. Message texts changed for FR03/FR04 only. **Cleanup:** `validateStockAmount` and `validateStockUnit` are now unused (replaced by `models/stock.ts`). They can be removed in a later tidy-up; they were left so as not to change more of the shared file. |

Line endings: Git warns "LF will be replaced by CRLF" for many files, including teammates' files that this work did not change. This is the repository's `autocrlf` normalisation; those files are not in the patch.

## 5. Possible conflicts with Daniel's auth and Supabase work

1. **Sign-out detection.** The coordinator cancels an account's reminders when `useSession().account` changes from that account to `null` or to another account. Daniel's `onAccountChange` must emit `null` **only for a real sign-out**, not during token refresh or a brief session reload. Otherwise reminders are cancelled by mistake (they come back at the next reconciliation, but notifications could be missed in between).
2. **Access-loss rule.** My code clears a profile's reminders when a repository throws `AppError` `not_found` or `not_allowed`, or when the profile is absent from a **successful** `listAccessibleProfiles()`. Daniel's Supabase adapter must therefore:
   - **throw** on network or auth failures (never return `[]` on error), or every reminder would be cancelled while offline;
   - map an RLS-hidden single row (PostgREST `PGRST116` from `.single()`) to `not_found`, and permission errors (`42501`) to `not_allowed`.
3. **`getProfile()` must return `timeZone`**, which reminder planning depends on.
4. **Expired session.** It should surface as `AppError('auth')`. My ViewModels show its message and keep the form input.
5. **AsyncStorage.** My keys are `medifamily:reminders:<accountId>:<profileId>`. If Daniel's sign-out ever calls `AsyncStorage.clear()`, the on/off choices are lost (pending notifications are still cancelled by prefix scan). Please remove only auth keys.
6. **`clearProfileReminders(accountId, profileId)`**: the signature is unchanged and is still called from Daniel's profile-delete and leave-profile code.
7. **Contract tests** (`mazenRepositoryContract.test.ts`) import the demo adapter and `setDemoCurrentAccount`. If the demo adapters are deleted when Supabase lands, these tests must be re-pointed (e.g. to a local Supabase), not silently removed.
8. **Merge overlap:** none expected. Daniel's files (`views/profiles`, `views/auth`, sharing, auth/profile repositories, contexts) were not modified.

## 6. `documentRepository` methods required by the prescription module

Already used (exist in the demo):

```ts
list(profileId: string): Promise<MedicalDocument[]>
// used for "Link an existing medical document"; must include prescription attachments

create(profileId: string, details: DocumentDetails, file: PickedFile): Promise<MedicalDocument>
// called with { title: 'Prescription — <doctor>' (≤100 chars), category: 'prescription',
//   relevantDate: <visit date> }; must upload the bytes ONCE to private storage and
//   return the saved row (its id is then linked as attachment_document_id)
```

Needed for the Supabase version (new; proposed signatures):

```ts
get(profileId: string, documentId: string): Promise<MedicalDocument | null>
// null when deleted or not accessible -> prescription page shows "attached document was deleted"

getViewUrl(document: MedicalDocument): Promise<string>
// short-lived signed URL for the private bucket, used by AttachmentPreview / opening the file
```

Behaviour required from the existing `remove(profileId, id)`: clear `prescriptions.attachment_document_id` **and increment those prescriptions' `version`** (data plan §7), in the same transaction as the document delete.

Optional: a route parameter (e.g. `/profiles/<id>/documents?documentId=<docId>`) so "Open in Medical documents" opens the exact file.

Not used by prescriptions: `updateDetails`. The prescription module never deletes documents; unlinking only sets the link to `null`.

## 7. Notification prefixes and the account-wide budget (updated 3 Dec 2026)

**Isolation (confirmed and tested).**
- Every medication reminder identifier is `mf-med:<accountId>:<profileId>:<medicationId>:<UTC dose time>:<text fingerprint>`, built only in `src/models/reminderPlan.ts`.
- Cancellation only touches pending identifiers with this account's (or profile's) `mf-med:` prefix, plus identifiers stored under `medifamily:reminders:<account>:<profile>`.
- `mf-apt:` notifications are never cancelled and **never counted** against the medication budget. Tests cover turning reminders off, signing out and the budget count.
- Appointments must use their own AsyncStorage key (not `medifamily:reminders:`).

**Correction 1: text changes now update pending notifications.** Before, an identifier depended only on the dose time, so renaming the medication, editing the dosage instructions or renaming the profile left the old text pending. Now the identifier ends with a fingerprint of the title and body (`contentKey`, 32-bit FNV-1a). Any text change gives a new identifier, so reconciliation cancels the old notification and schedules the new one. Unchanged text keeps the same identifier, so nothing is rescheduled. Covered by regression tests in `reminderPlan.test.ts` and `medicationReminders.test.ts`. A mutation check that removes the fingerprint makes 6 tests fail.

**Correction 3: account-wide budget.** The old per-profile cap of 30 is replaced by **one budget of 40 pending medication reminders per signed-in account on this phone** (`MAX_MEDICATION_REMINDERS`). This leaves at least 24 of iOS's 64 slots for `mf-apt:` and other notifications.
- `syncAccountReminders` (coordinator at sign-in / foreground, and after reminders are switched on or off) plans all reminder-enabled profiles together and keeps the soonest 40 (`allocateReminders`).
- `syncProfileReminders` (list page, after a save) may only use what is left after this account's other profiles' pending `mf-med:` reminders (`remainingBudget`). If that cut a profile's plan short, it reports `limited: true` and the account is rebalanced: always after a save or toggle, and on a list load when the profile got nothing.
- Other accounts are cancelled at sign-out, so their pending reminders are normally zero and do not use this budget.
- A mutation check that removes the cap makes 5 tests fail.

## 8. Hybrid reminder scheduling: review and remaining limitations (not implemented)

**FR03:** "If there is no end date, reminders shall continue until the medication is removed."

**Current behaviour:** dated notifications for today + 7 days, within the 40 budget, refilled whenever the app starts, resumes, loads Medications or saves a change.

**Proposed hybrid** (unchanged proposal, now reviewed against the 40 budget):
1. Open-ended, already-started medication **and** phone time zone = profile time zone: one repeating `DAILY` trigger per reminder time (`mf-med:<acc>:<prof>:<med>:daily-HHmm:<fingerprint>`). This costs 1 slot per daily time instead of about 8, so most accounts fit easily in 40.
2. Everything else: the current dated window.
3. On the last dated day: a single "Open MediFamily to keep medication reminders running" notice.
4. Medications page shows "Reminders scheduled until <date>" when only dated reminders are used.

**Remaining limitations even with the hybrid (must be stated in the report and demo):**

| Case | Limitation | Why | Mitigation |
|---|---|---|---|
| **Bounded treatments** (end date set) | Still dated; if the app is not opened for more than 7 days, reminders stop until it is opened, even though the treatment continues. | `DAILY` triggers cannot stop on an end date; using them would keep reminding **after** the treatment ended if the app is not opened, which FR03 forbids. | Last-day notice; refill on every open; the window could grow to 14 days when the budget allows. |
| **Bounded treatment ending inside the window** | Fully correct (no notification after the end date). | Dated triggers. | None needed. |
| **Phone time zone ≠ profile time zone** (e.g. caregiver travelling) | Dated only (same 7-day limit). | `DAILY` uses the phone's local clock; converting once would drift with daylight-saving changes in either zone. | Fall back to dated; reconcile on every open; the time-zone label is shown in the body. |
| **Daylight-saving change while the app stays closed** | Dated reminders are correct (computed per day in the profile zone); `DAILY` (same-zone case) follows the phone's clock, which equals the profile clock, so they also stay correct. | | |
| **Extended period without opening the app** | Open-ended + same zone: keeps reminding (meets FR03). Otherwise: stops after the window. Changes made by other caregivers are **not** received until the app is opened, so pending text and times can be outdated and a deleted medication can still remind. | No background sync (no background-task library; data plan §6 accepts "rechecks when it next receives fresh cloud state"). | Coordinator reconciles at every open; FR03/FR09 wording already says "when the device receives the change". |
| **More demand than 40** (many profiles × many daily times) | Only the soonest 40 are pending; later ones are added as earlier ones pass, at the next reconciliation. | Shared iOS limit. | The hybrid reduces demand; `limited` triggers a rebalance. |
| **Notification permission withdrawn in system settings** | Nothing is delivered until permission returns; the app shows it at the next open. | OS controls it. | "Retry reminders". |
| **Device delivery itself** | Not yet verified on a physical phone. | No device in these sessions. | `demo-checklist.md` §2.4. |

**Recommendation:** implement the hybrid after Supabase integration, together with tests for choosing `DAILY` vs dated, the zone-mismatch fallback, reconciliation of `daily-` identifiers, and the 40 budget, then verify on an Android development build and an iOS device.

## 9. Checks run for this review (2 Dec 2026, UTC)

| Command | Result |
|---|---|
| `npx jest --ci --verbose` | 7 suites, **108 / 108 passed** (includes the new `mf-apt:` assertions) |
| `npx tsc --noEmit` | exit 0 |
| `npx expo lint` | exit 0, 0 warnings |
| `git apply --cached --check` (temporary index) on `069aabd` and `aaf6035` | applies cleanly to both |

Raw outputs are in the ZIP under `checks/`.

## 10. Open items (as of 2 Dec; see §11 for 3 Dec)

- No Supabase persistence, RLS or server-side version checks yet (waiting for Daniel).
- No physical-device verification of notifications.
- AI engineering log: student review still pending.

## 11. Corrections round (3 Dec 2026): Mohab's correction list

| # | Request | Done | Where |
|---|---|---|---|
| 1 | Update pending notifications when the text changes at the same time | Yes: the identifier ends with a text fingerprint (`contentKey`), so a change replaces the old notification | `src/models/reminderPlan.ts` |
| 2 | Regression tests | Yes: +8 planner, +8 service tests | `reminderPlan.test.ts`, `medicationReminders.test.ts` |
| 3 | Account-wide budget of 40 | Yes: `MAX_MEDICATION_REMINDERS = 40`, `allocateReminders`, `remainingBudget`, `syncAccountReminders`, rebalance on `limited` | `reminderPlan.ts`, `medicationReminders.ts`, `medicationReminderActions.ts`, `useMedicationsViewModel.ts` |
| 4 | Keep `mf-med:` isolation | Yes: `mf-apt:` never cancelled or counted (tested) | §7 |
| 5 | Review the hybrid; document limitations | Yes (not implemented) | §8 |
| 6 | Handoff matches the shared contract | Yes: `has_profile_access`, composite foreign keys, no client UPDATE/DELETE, restricted RPCs (Daniel's pattern and error tokens), shared document repository | `integration-handoff.md` §2–3 |
| 7 | Keep all local changes and the complete patch | Yes: the original workspace is untouched; v1 and v2 patches are both in the ZIP | ZIP |

**Additional fix (blocker found in Daniel's handoff, `origin/daniel` §10 + `phone-tests-20261203.md`):** Expo Go on Android crashed at start with `Cannot find native module 'ExpoTopicSubscriptionModule'`. The cause was the top-level `import * as Notifications from 'expo-notifications'` in my `notificationService.ts`. The library is now loaded lazily, and never in Expo Go on Android (`Constants.executionEnvironment === 'storeClient'`). The Medications page says "Reminders are not available in Expo Go on Android. Install a development build…". A regression test simulates the crash. **Still to verify on Daniel's Android phone with Expo Go.** Reminders themselves need an Android development build or an iOS device.

**Clean workspace:** `git worktree add --detach ../MediFamily_Project-clean origin/mazen/medications` (`aaf6035`). The v2 patch applies cleanly, every file is byte-identical to the original workspace (line endings aside), and 127/127 tests, tsc and lint pass there too. `node_modules` is a junction to the original folder (nothing installed). No branch was created, and nothing was committed or pushed.

**Daniel's foundation checked (read-only):** `origin/daniel` `19f4634` changes **no file** that this patch changes, so no merge conflicts are expected. Contract details are in `integration-handoff.md` §2–3.
