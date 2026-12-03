# Implementation summary: Mazen (FR03, FR04, FR06)

Branch: `mazen/medications` (local working tree; **nothing committed or pushed**)
Session date: 2 Dec 2026

## 1. Status at a glance

| Area | Status | Notes |
|---|---|---|
| FR03 medications CRUD, validation | Done (demo storage) | Create, list, edit and confirmed delete, through `MedicationRepository` |
| FR03 reminders | Done; **not device-verified** | Profile time zone, deterministic IDs, diff-based reconciliation, root coordinator; unit-tested with mocks only |
| FR06 stock | Done (demo storage) | Strict parsing, all-or-none "not recorded", derived refill alert, safe −/+ |
| FR04 prescriptions | Done (demo storage) | Atomic save, same-profile links, attachment stored once through Mohab's `documentRepository` |
| Persistent cloud storage (Supabase) | **Not done: blocked** | Mazen chose to wait for Daniel's shared Supabase foundation. Demo data still resets on reload. |
| Row Level Security, server-side version checks | **Not done: blocked** | Same dependency; requirements listed in `integration-handoff.md` |

Only the reminder on/off setting and the scheduled notification IDs are persisted (on the device, with AsyncStorage). Medications, stock and prescriptions are **not** persistent yet.

## 2. MVVM: responsibilities by actual file

### Views (rendering, input, navigation, event wiring)
| File | Screen |
|---|---|
| `src/views/medications/MedicationListScreen.tsx` | Medications: grouped by treatment period, stock/refill line, reminder switch, retry button |
| `src/views/medications/MedicationFormScreen.tsx` | Add/Edit medication, plus "From a prescription" banner, stock link, saved-with-warning dialog |
| `src/views/stock/StockScreen.tsx` | Medicine stock: refill alert banner, groups (refill needed / in stock / not recorded) |
| `src/views/stock/StockFormScreen.tsx` | Update stock: −/+ (− disabled at 0 or blank), unit chips, alert preview |
| `src/views/prescriptions/PrescriptionListScreen.tsx` | Prescriptions: newest visit first |
| `src/views/prescriptions/PrescriptionDetailsScreen.tsx` | Prescription details: links to schedules, attachment, missing-attachment state, delete |
| `src/views/prescriptions/PrescriptionFormScreen.tsx` | Add/Edit prescription: medicine rows, schedule links, new file or existing document |

There are **7 screens**, as in the Phase 1 plan (dialogs and modes are not counted as screens). Route wrappers live in `src/app/(app)/profiles/[profileId]/…`.

### ViewModels (screen state, validation orchestration, actions)
| File | Responsibility |
|---|---|
| `src/viewmodels/medications/useMedicationsViewModel.ts` | Loads profile+medications, reconciles reminders, toggle/retry reminders, refresh errors, access loss |
| `src/viewmodels/medications/useMedicationFormViewModel.ts` | Form state, shared validation, save/delete with double-tap guard, stale handling, link to prescription, reload on focus when not dirty |
| `src/viewmodels/medications/medicationReminderActions.ts` | Shared actions: refresh one profile's reminders, refresh after save, reconcile a whole account |
| `src/viewmodels/medications/useMedicationReminderCoordinator.ts` | Root coordinator: sign-in/foreground reconciliation, sign-out cancellation |
| `src/viewmodels/stock/useStockViewModel.ts` | Stock list grouped by derived refill status |
| `src/viewmodels/stock/useStockFormViewModel.ts` | Stock form, −/+ stepping, all-blank handling, stale handling |
| `src/viewmodels/prescriptions/usePrescriptionsViewModel.ts` | Prescription list |
| `src/viewmodels/prescriptions/usePrescriptionDetailsViewModel.ts` | Details, linked schedules, confirmed delete with stale reload |
| `src/viewmodels/prescriptions/usePrescriptionFormViewModel.ts` | Form, medicine rows, upload once via `documentRepository`, link existing document, retry without re-upload |
| `src/viewmodels/shared/profileListState.ts` | List data tagged with its profile id, so an old response never shows under another profile |

### Models (types and pure rules; no React, no storage)
| File | Responsibility |
|---|---|
| `src/models/medicationValidation.ts` | FR03 form and repository validation (trim, real dates, 24-hour times, duplicates, reversed range, open-ended) |
| `src/models/stock.ts` | FR06 amount parsing, all-or-none form rule, `refillStatus`, `stockSummary`, `stepQuantity` |
| `src/models/reminderPlan.ts` | FR03 reminder planning in the profile time zone, deterministic IDs, `diffReminders` |
| `src/models/prescriptionValidation.ts` | FR04 form and repository validation |
| `src/models/Medication.ts`, `Prescription.ts`, `validation.ts`, `dateTime.ts` | Types; `needsRefill` now delegates to `refillStatus`; `PrescriptionInput.attachmentDocumentId`; `todayInTimeZone` |

### Repositories (data access)
| File | Responsibility |
|---|---|
| `src/repositories/medicationRepository.ts` | Interface unchanged |
| `src/repositories/prescriptionRepository.ts` | Interface changed: attachment is now an `attachmentDocumentId` link (no file upload inside prescriptions) |
| `src/repositories/demo/demoMedicationRepository.ts` | Uses the shared validation and stock rules |
| `src/repositories/demo/demoPrescriptionRepository.ts` | All checks before any change (no half-saved prescription), same-profile medication/document checks, medicine ids kept only if they belong to the prescription |

### Services (device APIs)
| File | Responsibility |
|---|---|
| `src/services/notificationService.ts` | `expo-notifications` wrapper: permission, Android channel, schedule **with a chosen identifier**, list pending, cancel |
| `src/services/medicationReminders.ts` | Reconciliation: `syncProfileReminders`, `clearProfileReminders` (contract kept for Daniel), `cancelAccountReminders`, `ReminderSyncError` |
| `src/services/reminderPreferences.ts` | AsyncStorage per account+profile; tolerant of corrupted values; `listReminderProfileIds` |

## 3. Shared files changed (for Daniel and Mohab to review)

| File | Change | Compatibility |
|---|---|---|
| `src/app/_layout.tsx` | Mounts `<MedicationReminderCoordinator />` inside `SessionProvider` | Renders nothing; reads session only |
| `src/viewmodels/shared/useReloadOnFocus.ts` | Optional `{ onForeground, pollMs }` options (30 s active polling) | Default behaviour unchanged for callers that pass nothing |
| `src/models/dateTime.ts` | Added `todayInTimeZone` | Additive |
| `src/models/validation.ts` | Treatment dates limited to 1900–2100; visit date ≥ 1900; prescribed-medicine limits | Only FR03/FR04 validators changed |
| `src/services/medicationReminders.ts` | `clearProfileReminders(accountId, profileId)` signature **kept**; it is used by Daniel's profile-delete and leave-profile code | Compatible |

I did **not** change Mohab's `documentRepository`, document screens, or any auth, profile or sharing code.

## 4. Behaviour details

### Medication save (FR03)
View `save()` → `useMedicationFormViewModel.save()` → `validateMedicationForm()` → `medicationRepository.create/updateMedication(id, expectedVersion, input)` → `refreshAfterSave()` → `syncProfileReminders()`. A reminder failure never turns a saved medication into a failed save. The user sees "Saved" with the reason and a retry path on the list.

### Reminders (FR03)
- **Planning:** one notification per dose for the next 7 days (plus today). **One account-wide budget of 40 pending medication reminders** on the phone, shared soonest-first across profiles (`allocateReminders`, `remainingBudget`, `syncAccountReminders`); `mf-apt:` appointment reminders are not counted. Times are read in the **profile's** time zone (`toTimestamp`).
- **No end date:** the window rolls forward at every reconciliation (sign-in, foreground, list load, after a save). There is no artificial cut-off and no endless repeat that would ignore an end date.
- **Platform limits:** iOS documents 64 pending local notifications per app, so the window is short and topped up. Pending reminders cannot update while the app is never opened, so if a caregiver never opens the app for more than 7 days, reminders stop until it is opened again. This limit is stated in the UI ("topped up each time the app opens").
- **Identifiers:** `mf-med:<accountId>:<profileId>:<medicationId>:<UTC dose time>:<text fingerprint>`. Scheduling the same dose with the same text reuses the same identifier, so there are no duplicates; changing the medication name, dosage instructions or profile name changes the fingerprint, so the pending notification is replaced with the new text. Cancellation only touches IDs with this account+profile prefix (plus IDs stored under this profile's key), so appointment reminders are never cancelled.
- **Cancellation:** deleted medication, ended treatment, reminders switched off, permission withdrawn, access loss (`clearProfileReminders`), sign-out (`cancelAccountReminders`).
- Delivery never changes stock and never marks a dose as taken.

### Stock (FR06)
Blank-all means "Not recorded" (null). A partly filled form is rejected instead of being saved as zero. Negative, non-finite, exponent, hex and more-than-2-decimal values are rejected; capsules and doses must be whole numbers. The refill alert is `quantity <= threshold`, derived each time and never stored. The − button cannot go below 0 and does nothing on a blank quantity.

### Prescriptions (FR04)
A new file is uploaded once with `documentRepository.create` (category "prescription"), then only its id is linked. If the prescription save then fails, the uploaded document is kept and re-used on retry, so it is never uploaded twice. Users can link an existing medical document instead. Delete keeps the linked schedules and documents.

### Concurrency and refresh
Every update or delete sends the loaded `version`, and stale writes are rejected with a "load latest" action that keeps the typed input. List pages refresh on focus, on return to the foreground and every 30 s while active. A failed refresh keeps the last list and shows "may be out of date". Access loss (not found / not allowed) clears the page and the reminders.

## 5. Known limitations (honest list)

1. **No persistence for my records** until Daniel's Supabase foundation exists (decision recorded in the AI log).
2. Version checks and same-profile checks are enforced in the demo adapter only; the database (RLS, constraints, transactional RPC) is not built.
3. Notification delivery has **not** been verified on a physical device.
4. Offline, timeout and expired-session errors come from the demo adapter's `AppError` codes. Real network classification belongs in the Supabase adapter.
5. On web, notifications and the camera are unavailable by design (the UI says so).
6. "Open attachment" opens the shared Medical documents page. A deep link to one document needs Mohab's route support.
