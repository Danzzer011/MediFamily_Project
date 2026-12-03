# Test results: Mazen (FR03, FR04, FR06)

All results below were produced in this session on **2 Dec 2026** (UTC times shown), on Windows 11 with Node v26.13.1, Jest ~29.7 and the jest-expo 57.0.6 preset (iOS platform default).
Nothing here was run on a physical phone.

## 1. Commands and overall results

| Check | Command | Run (UTC) | Result |
|---|---|---|---|
| Baseline tests, before any change | `npx jest --ci` | 2 Dec 2026, before edits | 2 suites / 14 tests passed |
| Baseline type check | `npx tsc --noEmit` | before edits | exit 0 |
| Baseline lint | `npx expo lint` | before edits | exit 0 |
| Final tests | `npx jest --ci --verbose` | 2026-12-02 16:56 | **7 suites / 108 tests passed** |
| Final type check | `npx tsc --noEmit` | 2026-12-02 16:56, re-run after the last fix | **exit 0** |
| Final lint | `npx expo lint` | 2026-12-02 16:56, re-run after the last fix | **exit 0, 0 warnings** |
| Re-run after the focus-reload fix | `npx jest --ci` | after the browser-found bug fix | 108 passed |
| Technical review run (tests now use the `mf-apt:` prefix) | `npx jest --ci --verbose`, `npx tsc --noEmit`, `npx expo lint` | 2026-12-02 ~17:20 | 108 passed; exit 0; exit 0 (0 warnings) |
| **Corrections round (3 Dec)**, original workspace (`069aabd` + changes) | same three commands | 2026-12-03 | **8 suites / 127 passed**; exit 0; exit 0 |
| **Corrections round (3 Dec)**, clean worktree (`origin/mazen/medications` `aaf6035` + v2 patch) | same three commands | 2026-12-03 | **8 suites / 127 passed**; exit 0; exit 0 |

There were no pre-existing failures.

## 2. The required unit tests (coursework minimum: 3)

| # | Test file | Behaviour under test | Expected | Actual | Status |
|---|---|---|---|---|---|
| 1 | `src/models/stock.test.ts` | Refill logic: below, **equal to**, above threshold; unknown/NaN/Infinity values; alert clears above threshold; amount parsing; all-blank = not recorded; −/+ never negative | Parameterised cases give `refill_needed` / `in_stock` / `not_recorded` | 38 tests passed | **Pass** |
| 2 | `src/models/medicationValidation.test.ts` | Invalid dates (30 Feb, month 13, wrong format), invalid times (24:00, 08:60, 8am…), duplicates (`8:00` = `08:00`), reversed range, **valid open-ended treatment** (end = null), repository-side recheck | Invalid input rejected with field messages; valid input accepted | 24 tests passed | **Pass** |
| 3 | `src/models/reminderPlan.test.ts` | Reminder planning: treatment boundaries in the profile time zone, not-started/ended, open-ended rolling window, deterministic IDs, cap; diff: no duplicates, re-schedule lost ones, cancel after deletion, cancel when disabled without touching other modules/profiles | As listed | 12 tests passed | **Pass** |
| 4 | `src/services/medicationReminders.test.ts` | Reconciliation with **only the boundaries mocked** (`expo-notifications`, AsyncStorage): disabled by default, no duplicates on refresh, deletion, disabling, ended treatment, permission withdrawn, scheduling failure plus retry, access loss, sign-out | As listed | 9 tests passed | **Pass** |
| 5 | `src/repositories/demo/mazenRepositoryContract.test.ts` | Contract tests on the demo adapter: deletion rules, stale edit/delete rejection, pending invitation gives no access, accepted member has access, no cross-profile links, no half-saved prescription, repository rejects invalid stock | As listed | 11 tests passed | **Pass** |

### Mutation check (do the tests catch real mistakes?)

Each rule was broken on purpose, the related tests were run, and the file was restored afterwards:

| Deliberate bug | Tests run | Result |
|---|---|---|
| Refill alert `<=` changed to `<` | stock tests | 3 failed (caught) |
| Reconciliation schedules everything again (duplicates) | reminder service tests | 2 failed (caught) |
| Treatment-period check removed from the planner | planner tests | 3 failed (caught) |
| Prescription delete also deletes medications | contract tests | 2 failed (caught) |

### Added on 3 Dec 2026 (corrections round)

| Test file | Behaviour | Result |
|---|---|---|
| `src/models/reminderPlan.test.ts` (+8) | Text change (medication name, dosage, profile name) gives new identifiers so the pending notification is replaced; unchanged text is not rescheduled; account budget 40; soonest-first allocation; remaining budget ignores `mf-apt:`, the profile itself and other accounts | Pass |
| `src/services/medicationReminders.test.ts` (+8) | On the mocked phone: rename, dosage and profile-name changes update the shown text without duplicates; unchanged = no reschedule; one profile capped at 40; three profiles share 40 while 20 `mf-apt:` stay untouched; a starved profile is rebalanced by the account sync; another account is not counted | Pass |
| `src/services/notificationService.test.ts` (new, 3) | Expo Go on Android: reminders reported unavailable and `expo-notifications` never loaded (the mock throws the real `ExpoTopicSubscriptionModule` error); a dev build loads it on first use; iOS stays supported | Pass |

Mutation checks for this round: removing the text fingerprint → 6 failures; removing the 40 cap → 5 failures; putting back the top-level `expo-notifications` import → 2 failures. All reverted.

## 3. Manual checks actually executed (Expo web on localhost, demo data)

Started with `npx expo start --web --port 8081`, signed in with the synthetic seed account from `demoDatabase.ts`.

| Check | Steps | Expected | Actual | Status |
|---|---|---|---|---|
| Medications list | Profile "Demo Father" → Medications | Person, time zone, times, dates, refill line | "For Demo Father · times are Cairo time", "Refill needed: 12 tablets left" | **Verified (web)** |
| Form validation | Add medication: name of spaces, duplicate `8:00`, end 2020-01-01 → Save | Field errors, nothing saved | All four errors shown | **Verified (web)** |
| Stock validation | Update stock: quantity `-5` → Save | Field error | "Enter the remaining quantity as a number of 0 or more…" | **Verified (web)** |
| Refill clears | Quantity 20 (threshold 14) → Save | List shows no refill alert | "Stock: 20 tablets left" | **Verified (web)** |
| Bug found and fixed | Edit medication → Update stock → back → Save changes | Should save | **First run: wrongly rejected as stale.** Fixed (form reloads on focus when it has no unsaved edits). **Re-run: saved.** | **Fixed and re-verified (web)** |
| Prescription delete keeps schedule | Prescription details → Delete → confirm | Prescription gone, Metformin schedule kept | Empty prescription list; "Medications, 1 active" | **Verified (web)** |
| Console errors | Browser console after the flows | None | None | **Verified (web)** |

## 4. Not run / blocked

| Check | Why it is blocked | How to run it later |
|---|---|---|
| Persistence after app restart | No Supabase foundation yet (Mazen: "wait for Daniel"); the demo resets on reload | `demo-checklist.md` §2, step 1 |
| Shared access between two accounts on two devices | Needs the real backend | `demo-checklist.md` §2, step 2 |
| RLS / server-side same-profile and version checks | Needs migrations on Supabase | `integration-handoff.md` §3 |
| Notification permission prompt and **delivery** on a phone | No physical device in this session; web cannot schedule | `demo-checklist.md` §2, step 4 (Android development build or iOS device) |
| Camera / PDF attachment on a phone | Device needed; camera is Mohab's feature | `demo-checklist.md` §2, step 5 |
| Real network failure / timeout / expired session | The demo adapter only simulates offline writes | After the Supabase adapter exists |
