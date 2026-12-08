# AI engineering log: Mazen (FR03, FR04, FR06)

Module: medications, medicine stock and prescriptions
Branch: `mazen/medications`
AI tool: Claude (Anthropic), used as a coding assistant in Claude Code (desktop app)

## How to read this log

- Each entry records one AI interaction that changed or assessed project work.
- **Student review / decision** is written by Mazen only. The AI has marked it **Pending** until Mazen adds his own review. The AI has not invented any student decision, review or test result.
- Earlier AI interactions (Phase 1, and the team plan "Claude's read-only audit" mentioned in the team allocation PDF) are **not** reproduced here. Their full contents were not available in this session, so they are not claimed as logged.
- Dates are the session date shown by the tool environment (2 Dec 2026).

---

## Entry 1: Phase 2 implementation session (2 Dec 2026)

### Prompt / task (summary of the actual prompt)

Mazen gave one long instruction prompt plus two PDFs: the Phase 1 report (`medifamily_phase1.pdf`) and the team plan (`T2SEMA.pdf`). The prompt asked the AI to:

- implement his complete Phase 2 scope in the real repository: FR03 medications and reminders, FR04 prescriptions, FR06 stock
- follow MVVM, keep the team's boundaries (Daniel: auth/profiles/Supabase foundation; Mohab: documents/calendar/camera; Saged: proposed FR10), and avoid taking over other modules
- add validation, error handling, at least three unit tests, a results report, report amendments, a team checklist and this log
- obey strict Git rules: no commits or pushes unless asked, no AI attribution in commits, never change global Git config

The coursework requirement list was pasted with the prompt: amended report, validation and exceptions, one Google API, one device feature, persistent storage, 3 unit tests with results, AI log.

### Step 1: workspace check (AI action, verified)

- The session was first opened in the wrong repository, `Car_Used_Data_mining` (remote `AminoMO12/Car_Used_Data_mining`), which contained only `.gitignore`.
- The AI searched locally and found `C:\Users\mazen\OneDrive\Desktop\mobile-app-Mediafamily\MediFamily_Project` (remote `Danzzer011/MediFamily_Project`). It switched the session there, with Mazen's approval via the folder-access prompt.
- Branch state: `mazen/medications` already existed and pointed at the same commit as `main` and `origin/main` (`069aabd`). The working tree was clean.

### Step 2: inspection findings (AI output, verified by reading files and git)

- The Phase 1 prototype already had full MVVM screens for medications, stock and prescriptions, with ViewModel hooks and repository interfaces.
- **All repositories are in-memory demo adapters** (`src/repositories/demo/*`). There is no Supabase client, no `.env` template and no SQL migration on any branch (`main`, `daniel`, `member-c`, `mazen/medications`).
- Reminder code existed (`src/services/medicationReminders.ts`), but it cancelled and rescheduled every reminder on each load. It used the **device** time zone instead of the profile's, and its random notification IDs did not identify account, profile or reminder type.
- Prescription attachments were stored by the prescription repository itself, which bypassed Mohab's `documentRepository` and amounted to a second storage path.

### Step 3: baseline checks (commands actually run, before any change)

| Check | Command | Result |
|---|---|---|
| Unit tests | `npx jest --ci` | 2 suites, 14 tests, all passed |
| Type check | `npx tsc --noEmit` | exit 0 |
| Lint | `npx expo lint` | exit 0 |

### Step 4: decision requested from Mazen (recorded verbatim)

The AI asked how to connect the module, because the Supabase foundation is Daniel's and does not exist yet. Mazen answered: **"Wait for Daniel"** (skip backend work) and, on credentials, **"wait for dany"**.

Consequence: this session adds **no** Supabase client, adapters, migrations or new backend dependency. Persistent cloud storage for FR03/FR04/FR06 is therefore **not implemented**. It stays blocked on Daniel's foundation (see `integration-handoff.md`).

### Generated output (summary)

Full file list and responsibilities: `implementation-summary.md`.

- **New pure rules:** `medicationValidation.ts`, `stock.ts`, `reminderPlan.ts`, `prescriptionValidation.ts`.
- **Reminders rewritten** around deterministic notification identifiers and a diff (cancel only what is no longer wanted, schedule only what is missing). It uses the profile time zone, plus a root coordinator for sign-in, foreground, access loss and sign-out.
- **Prescription attachments** now go through Mohab's `documentRepository` (stored once, then linked). An existing document can be linked, and a retry re-uses an already uploaded file.
- **ViewModels:** double-tap guards (`useRef`), clear stale-record messages that keep the typed input, refresh on foreground plus 30 s polling (opt-in options on the shared `useReloadOnFocus`), and list data tagged with its profile id.
- **Tests:** 5 new test files, 94 new tests. **Docs:** six files in `docs/mazen/`.

### Critical evaluation and risks (AI's own assessment, to be checked by Mazen)

- **Problems the AI found in the earlier code:** reminders used the device time zone, not the profile's. Every load cancelled and rescheduled everything. Random IDs could not be told apart from other modules' notifications. The prescription repository stored attachments itself, bypassing FR07.
- **Mistake the AI made and then caught:** adding an "Update medicine stock" link on the Edit medication page meant the edit form kept an old version after a stock update, so the next save was wrongly rejected as stale. This was **found in the browser test**, fixed (the form reloads on focus when it has no unsaved edits) and re-verified.
- **Another mistake caught by tooling:** the first version of the list ViewModels reset state inside `useEffect`, which the project's lint rule `react-hooks/set-state-in-effect` rejects. It was replaced by "data tagged with its profile id", which also guarantees an old answer never shows under another profile.
- **Remaining risks:**
  - The AI cannot run the app on a phone, so notification **delivery** is not verified; only scheduling logic is tested, with mocked boundaries.
  - Demo repositories still reset on reload. Without Daniel's backend, "changes persist after restart" (team definition of done) is not met.
  - The 7-day rolling window means reminders stop if the app is not opened for more than 7 days. This is a deliberate trade-off against the iOS pending-notification limit and must be explained in the demo.
  - Shared files were changed (listed in `implementation-summary.md` §3). The changes are opt-in or backward compatible, but Daniel and Mohab should review them.
  - The contract tests run against the demo adapter, not Supabase. They do not prove RLS or transactions.

### Verification evidence (actually executed)

- `npx jest --ci --verbose`: 7 suites, 108 tests passed (2026-12-02 16:56 UTC; re-run after the last fix, 108 passed).
- `npx tsc --noEmit`: exit 0. `npx expo lint`: exit 0, 0 warnings.
- Mutation check: 4 deliberate bugs, each caught by failing tests, then reverted (`test-results.md` §2).
- Browser checks on Expo web (localhost, synthetic seed data): validation errors, stock rejection of `-5`, refill clearing at 20 > 14, bug found and fixed, prescription delete keeps the schedule, no console errors (`test-results.md` §3).
- **Not executed:** a physical device, Supabase, two-account sharing, offline on a real network.

### Changes made by the student after this output

None recorded yet. **Mazen to fill in.**

### Student review / decision

**Pending: Mazen to complete.** Suggested points to record in your own words: whether you accept the 7-day rolling reminder window, the all-or-none stock rule, the "wait for Daniel" decision, and the shared-file changes.

---

## Entry 2: technical review (2 Dec 2026) and corrections round (3 Dec 2026)

### Prompt / task (summary)

1. **2 Dec:** Mohab sent a review request (forwarded by Mazen). It asked to verify repo/branch state against `origin/main`, review shared files, list conflicts with Daniel's work, document the `documentRepository` methods, confirm `mf-med:` vs `mf-apt:`, assess the 7-day limit, run all checks, and deliver a review ZIP. No commits, Supabase work, dependency changes or history rewriting.
2. **3 Dec:** Mohab sent a correction list (forwarded by Mazen):
   1. update notifications whose text changes at the same time;
   2. add regression tests;
   3. replace the per-profile cap with an account-wide budget of 40;
   4. keep `mf-med:` isolation;
   5. review the hybrid and document its limitations;
   6. align the handoff with the shared DB contract (`has_profile_access`, composite foreign keys, no client UPDATE/DELETE, restricted RPCs, shared document repository);
   7. keep all local changes and the patch.

   He also asked for a clean workspace on `origin/mazen/medications` to verify the patch, without any force-push, reset, rebase or commit.

### Generated output (summary)

- **2 Dec:**
  - `git fetch` showed **every remote branch had been force-pushed**. The content was identical except `.gitignore` (5 AI-tool ignore lines removed) and one removed `Co-Authored-By: Claude` trailer. The AI reported this and did not touch the remote.
  - It wrote `technical-review.md` and built the v1 patch with a temporary Git index (the real index was untouched).
  - It switched the isolation tests to the real `mf-apt:` prefix and produced the review ZIP.
- **3 Dec:**
  - **Text fingerprint in identifiers:** reminder identifiers now end with a fingerprint of the text (`contentKey`).
  - **Account-wide budget:** `MAX_MEDICATION_REMINDERS = 40`, with `allocateReminders`, `remainingBudget`, `syncAccountReminders`, and a rebalance when a profile is `limited`.
  - **Tests:** 19 new tests.
  - **Docs:** the handoff was rewritten to Mohab's contract and to Daniel's published foundation (read from `origin/daniel` `19f4634`, read-only), and the hybrid limitations table was added.
  - **Clean workspace:** a detached worktree at `aaf6035` with the v2 patch applied; tests run in both workspaces.
- **Additional fix (not in Mohab's list):** Daniel's handoff reported that Expo Go on Android crashes at start because of this module's top-level `expo-notifications` import. The AI made the import lazy and disabled reminders in Expo Go on Android (with a message), and added a regression test that simulates the crash.

### Critical evaluation and risks

- **Bug the AI introduced and caught during this round:** the first account-wide version planned each profile already cut to 40, so a profile could never report `limited` and rebalancing would never start. A failing test exposed it; the fix plans the full demand and applies the budget once.
- **The Expo Go fix is unverified on a phone.** It rests on Daniel's error report and on Expo's documented removal of notification support from Expo Go on Android (SDK 53+). It must be checked on Daniel's Android phone.
- **In-app reminders are still device-unverified.** In Expo Go on Android the module is now off by design.
- **Integration gap still present:** in Daniel's `supabase` data mode, my screens still use the demo repositories and will fail with a real login until my Supabase adapter exists.
- **Hybrid not implemented:** it is documented only. Bounded treatments and mismatched time zones still stop reminding if the app is not opened for more than 7 days.
- **Composite foreign-key dependency:** the design needs Mohab to add `UNIQUE (id, profile_id)` on `medical_documents`.

### Verification evidence (executed)

- Original workspace (`069aabd` + changes): `npx jest --ci --verbose` **8 suites / 127 passed**; `npx tsc --noEmit` exit 0; `npx expo lint` exit 0.
- Clean worktree (`aaf6035` + v2 patch): **127 passed**, tsc 0, lint 0. Files are identical to the original (`diff --strip-trailing-cr`).
- Mutation checks:
  - fingerprint removed → 6 failures;
  - cap removed → 5 failures;
  - top-level import restored → 2 failures.

  All were reverted.

### Student review / decision

**Pending: Mazen to complete** (e.g. whether to accept the 40 budget and rebalance rule, the Expo Go guard, and the hybrid plan for after Supabase).

---

## Entry 3: checkpoint, Supabase integration and prescription draft (3–8 Dec 2026)

### Prompt / task (summary)
- **3 Dec, from Mohab** (forwarded by Mazen), in steps:
  1. a local checkpoint commit of the approved corrections, with the existing Git identity and no co-author trailer;
  2. integrate `origin/daniel` with normal Git history in an isolated workspace;
  3. write the medications migration under the shared contract;
  4. implement the Supabase medication repository;
  5. no final prescription migration until Mohab's `medical_documents` is applied;
  6. prepare database tests.

  Restrictions: no shared-database changes, no SDK upgrade, no force-push, rebase or push.
- **8 Dec, from Mohab** (forwarded by Mazen): five checks his deletion workflow needs from the prescription schema.

### Generated output (summary)
- Checkpoint `37cda75` (local branch `mazen/medications-checkpoint`); merge `be748fd` of `origin/daniel`.
- Medication migration (RLS SELECT/INSERT, RPC writes with profile lock and version check, Daniel's triggers).
- Supabase medication adapter with 20 tests.
- `pendingPrescriptionRepository` for `supabase` mode.
- Prescriptions **draft** in `supabase/drafts/`.
- Two local database runners (PGlite).

### Critical evaluation and risks
- **Bugs the AI caught in its own draft before reporting:**
  - `save_prescription` first inserted and then updated a new prescription, which would have started it at version 2;
  - the "link cleared" trigger also fired when a link was **set**, which would have bumped the version twice.

  Both were fixed before the tests were run.
- **Test-harness problems found by running:**
  - the Jest mock factory referenced non-`mock`-prefixed variables;
  - the contract test failed after the merge because Daniel's client imports AsyncStorage;
  - a meaningless self-comparison assertion was replaced with a behaviour check.
- **The local database checks are an emulation:**
  - `auth.uid()`, the roles and Supabase's grants are stand-ins, and `medical_documents` is a stand-in for Mohab's table;
  - they prove the SQL logic on PostgreSQL 17, not the Supabase deployment;
  - the real-account runs are still pending.
- **Design decision with a team impact:** the write RPCs take `p_profile_id`, so missing-vs-no-access never leaks. This changed my repository interface.
- Dependencies were installed only from Daniel's lockfile (`npm ci`) in the isolated worktree. PGlite was installed only in a temporary folder.

### Verification evidence
- Jest: 188/188, with tsc and lint passing.
- Local database checks: medications 50/50, prescriptions draft 37/37.
- Mutation checks: 4 rules removed, each caught.
- Not applied to any Supabase project.

### Student review / decision
**Pending: Mazen to complete.**

### Entry 3 addendum: Mohab's handoff (8 Dec 2026)
- **Task:** verify the prescription draft against Mohab's real `medical_documents` migrations and deletion flow (`Mazen_Handoff.zip`).
- **Handling:** the ZIP was extracted into an isolated scratch folder and read only; none of its code was executed except its SQL migrations inside the local PostgreSQL emulation.
- **Findings and changes:**
  - the medications migration timestamp `20261203120000` sat between two of Mohab's applied migrations, so it was renamed to `20261208120000`;
  - the draft needed no change; 43/43 on his real migrations;
  - his own deletion-migration guard accepts the draft's foreign key and rejects a broken one.
- **Problem in the AI's own harness:** the test upload used `INSERT … RETURNING`, which his storage policies correctly refuse (no client reads). It was fixed in the test, not in his schema.
- **Still unverified:** everything on the real MediFamily-test project (Edge Function over HTTP, real Storage).
- **Student review:** pending.
