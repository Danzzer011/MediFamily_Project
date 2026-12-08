# Medication and stock Supabase integration: status (8 Dec 2026)

Branch `mazen/medications-supabase` (local only, not pushed). Workspace: `MediFamily_Project-supabase`.

## 1. Git

| Step | Result |
|---|---|
| Checkpoint commit of the approved corrections | `37cda75` on `mazen/medications-checkpoint`, based on `origin/mazen/medications` `aaf6035`. Author Mazen Moataz, no co-author trailer. |
| Daniel's foundation | normal merge of `origin/daniel` `19f4634` → `be748fd`, no conflicts |
| Supabase work below | **not committed yet** (waiting for review) |
| Original workspace (`MediFamily_Project`, `069aabd` + changes) and the v1/v2 patches | untouched |

## 2. Database: `supabase/migrations/20261208120000_medications_and_stock.sql` (draft, not applied)

- Table `medications`:
  - `profile_id → family_profiles on delete cascade`;
  - checks matching the app rules: names, times 1–12 distinct HH:mm, dates 1900–2100, end ≥ start, stock all-or-none, 0–100000 with 2 decimals, whole capsules/doses;
  - `unique (id, profile_id)` for future same-profile links.
- Daniel's shared triggers (`tg_set_insert_defaults`, `tg_protect_columns`, `tg_bump_version`), plus `medications_05_normalise` (trims text, sorts times).
- RLS with SELECT + INSERT policies via `has_profile_access`. UPDATE/DELETE are revoked from `authenticated`.
- RPCs `update_medication`, `update_medication_stock`, `delete_medication`:
  - order: `require_version` → signed in → arguments (`validation:<message>`) → `lock_profile_for_change` → lock medication → compare version;
  - errors: `stale_record`, `not_found`, `not_allowed`, `validation:`;
  - they take `p_profile_id`, so an outsider always gets `not_found` and nothing about other profiles' records is revealed.
- Timestamp `20261208120000` (renamed from `20261203120000` on 8 Dec): after Daniel's two **and** after Mohab's three already-applied document migrations (`20261202120500`, `20261203000100`, `20261206000100`).

## 3. App

- `src/repositories/supabase/supabaseMedicationRepository.ts`:
  - uses `getSupabase()`, `requireUserId()` and `unwrap()` / `toSupabaseAppError()` (Daniel);
  - plain insert for create, RPCs for changes;
  - times `HH:mm:ss` → `HH:mm`; numeric → number; unknown stock stays `null`.
- `medicationRepository` picks the adapter by `DATA_SOURCE`, so demo mode is unchanged.
- **Interface change (mine only):** `updateMedication` / `deleteMedication` / `updateStock` now take `profileId` first. The callers (the medication form and stock form ViewModels, the demo adapter, the contract tests) are updated.
- Prescriptions in `supabase` mode: `supabasePrescriptionRepository` (switched on after merging Mohab's de1599c, whose documentRepository uses Supabase). Until the prescriptions migration is applied, these screens show the load error.
- MVVM, validation, refill rules, version protection, demo mode and `mf-med:` reminder isolation are unchanged.

## 4. Prescriptions: `supabase/drafts/prescriptions.draft.sql` (draft only)

Not a migration until Mohab's `medical_documents` is applied and verified. It answers his five checks (8 Dec):

| Mohab's check | How | Local result |
|---|---|---|
| 1. composite foreign key (attachment_document_id, profile_id) → medical_documents (id, profile_id) | `prescriptions_attachment_same_profile` | PASS (#8–10) |
| 2. ON DELETE SET NULL for attachment_document_id only | `on delete set null (attachment_document_id)` (PostgreSQL 15+) | PASS (#11, #15) |
| 3. prescription version increments when its document is deleted | the foreign-key action updates the prescription row, which runs `tg_bump_version`; **no trigger on Mohab's table** | PASS (#16, #20) |
| 4. attaching a pending-deletion document is rejected | `prescription_check_links` reads `deletion_pending` under `for share` after the profile lock | PASS (#12–13) |
| 5. details, medicines and schedules intact after document deletion | only the link column is cleared | PASS (#17–19) |
| (8 Dec) `attachment_document_id` **not** in `tg_protect_columns`; attachment changes only through the version-checked `save_prescription` | `prescriptions_20_protect_columns` uses `tg_protect_columns()` with no extra columns | PASS (#8a–8e) |

What the draft needs from Mohab's migration:
- `medical_documents` has `unique (id, profile_id)` and `deletion_pending boolean not null`;
- its read policy hides pending rows, so the prescription page shows "attached document was deleted";
- its deletion workflow marks the row pending under the profile lock and then deletes the row (not only the file), so the foreign key clears the link;
- a timestamp, so the prescriptions migration can be numbered after it;
- for the adapter: the Supabase `documentRepository` (`list`, `create`, `get`, `getViewUrl`), so attachments are uploaded and opened only through his code.

## 5. Checks run (8 Dec 2026)

| Check | Result |
|---|---|
| `npx jest --ci` (integration worktree, combined code) | **15 suites / 188 tests passed** |
| `npx tsc --noEmit` | exit 0 |
| `npx expo lint` | exit 0 |
| Local DB, medications (PGlite, PostgreSQL 17.5) | **50/50** |
| Local DB, prescriptions draft with a stand-in `medical_documents` | **42/42** (incl. attachment replace/remove through the RPC) |
| Local DB, prescriptions draft on **Mohab's real migrations** with his deletion flow (begin → object removed → finish, as service_role) | **43/43** |
| Mohab's own deletion-migration guard run after the draft | accepts the foreign key; rejects a broken one |
| Mutation checks (5 rules broken on purpose) | all caught; adding `attachment_document_id` to `tg_protect_columns` → 6 failures (RPC changes undone **and** the FK `SET NULL` on document deletion undone) |

## 6. Remaining blockers

1. Approval to apply the medication migration to the **test** project, then a re-run of the scenarios with real accounts (nothing has been applied anywhere).
2. Mohab's `medical_documents` migration must be applied and verified first; then the prescriptions migration and the Supabase prescription adapter, tested together.
3. Mohab's Supabase `documentRepository` must be merged before the prescription adapter can attach or open files.
4. Review and approval before committing these changes and before any push. Nothing goes to `main` until reviewed.
5. Phone checks: Expo Go Android opening Medications without crashing, and reminder delivery on a development build or iOS device.

## 7. Profile deletion (Daniel's questions, 8 Dec 2026)

| Daniel's point | Answer |
|---|---|
| 1. Deployment | Not deployed yet. Order and preflight: `prescriptions-preflight-and-integration-plan.md`. Deployment will be coordinated with Mohab (he approves) after Daniel reviews `20261208120000_medications_and_stock.sql`. **Appointments and health_measurements are Mohab's tables; I have no changes to them.** |
| 2. FKs to `family_profiles` | `medications.profile_id` and `prescriptions.profile_id`: `on delete cascade`. `prescription_medicines` has no direct FK to `family_profiles`: it is removed through `(prescription_id, profile_id) → prescriptions on delete cascade`. |
| 3. Link FKs | `(attachment_document_id, profile_id) → medical_documents (id, profile_id) on delete set null (attachment_document_id)` and `(medication_id, profile_id) → medications (id, profile_id) on delete set null (medication_id)`, as requested |
| 4. Files | No own bucket, folder or upload. Attachments use only Mohab's `medical_documents` + `medical-documents` Storage path (`documentRepository`). |
| 5. Hand-off | After deployment: branch, commit and file names: `20261208120000_medications_and_stock.sql`, `20261208120100_prescriptions.sql` (from `supabase/drafts/prescriptions.draft.sql`) |

Local cascade test (`supabase/tests/mazen/profile-cascade-test.mjs`, full schema incl. Mohab's real migrations): deleting a profile with a linked medication, a prescription with 2 medicines and an attachment removes all of them with no trigger error. A second profile keeps its rows, prescription version and attachment. Storage objects are not removed by the row cascade (that is the profile-deletion cleanup's Storage step).
