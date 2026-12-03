# Integration handoff: Mazen's module (FR03, FR04, FR06)

## 1. Decision recorded

On 2 Dec 2026 Mazen chose **"Wait for Daniel"** for the Supabase connection. This branch therefore contains **no** Supabase client, adapter, migration or new dependency. The repository interfaces are ready for a Supabase adapter to be dropped in.

## 2. Daniel's shared foundation: status (checked on `origin/daniel` `19f4634`, 3 Dec 2026)

Not merged into `main` yet; read-only check, nothing pulled into this branch.

| Need | Status on `origin/daniel` | What my adapter will use |
|---|---|---|
| Supabase client + env template | Done: `src/config/supabase.ts` (`getSupabase()`, `requireUserId()`), `.env.example` with `EXPO_PUBLIC_SUPABASE_URL` + `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (publishable key only) | `getSupabase()` |
| Demo/Supabase switch | Done: `src/config/dataSource.ts` (`EXPO_PUBLIC_DATA_SOURCE`) | `medicationRepository` / `prescriptionRepository` pick the adapter by `DATA_SOURCE` |
| Real auth + session restore | Done (encrypted session on phones) | `Account.id` = Supabase user id |
| Access helper | Done: `public.has_profile_access(uuid)` | RLS and RPC checks (§3) |
| Shared triggers + RPC pattern | Done: `tg_set_insert_defaults`, `tg_protect_columns`, `tg_bump_version`, `require_version`, `lock_profile_for_change` | §3.3–3.4 |
| Error mapping | Done: `toSupabaseAppError`, `unwrap` | reused unchanged |
| `getProfile` returns `timeZone` | Done (`time_zone` column) | reminder planning |
| Migration order | `20261202000000…`, `20261202000100…` applied to the test project | mine gets a later timestamp, e.g. `20261204000000_medications_prescriptions.sql` |

Integration risk found: in `supabase` mode, my screens still use the **demo** repositories, which need a demo login. With a real Supabase login they fail with "session has ended" until my adapter exists. Do not demo `supabase` mode on Medications, Stock or Prescriptions before that.

Contract points from my earlier review that Daniel's code must keep (still valid):
- `onAccountChange` emits `null` only on a real sign-out.
- `listAccessibleProfiles()` throws on network or auth failure (never returns `[]`).
- No `AsyncStorage.clear()` on sign-out. His session is stored encrypted in AsyncStorage, so it should delete only its own keys.
- `clearProfileReminders(accountId, profileId)` keeps its signature (his profile-delete and leave code call it).

## 3. My migration and adapter: aligned with the shared database contract

Status: **specification only.** Nothing here is implemented yet (no Supabase work before approval). It follows the shared contract Mohab sent on 3 Dec 2026 and Daniel's published foundation (`origin/daniel` `19f4634`, `supabase/HANDOFF.md`).

### 3.1 Access rule: `has_profile_access(uuid)`
- All checks use the shared function **`has_profile_access(p_profile_id uuid) returns boolean`** (creator or accepted member; a pending invitation gives no access). It is owned by Daniel's foundation migration. My migration only calls it and never redefines it.
- RLS on `medications`, `prescriptions` and `prescription_medicines`: `SELECT` policy `using (has_profile_access(profile_id))`.

### 3.2 Cross-profile protection: composite foreign keys
Each table carries `profile_id`, and links are composite foreign keys, so a row can only point to a row **of the same profile**. This is enforced by the database, not by triggers or the app.

| Table | Key / link | Rule |
|---|---|---|
| `medications` | `UNIQUE (id, profile_id)` | target for schedule links |
| `prescriptions` | `UNIQUE (id, profile_id)` | target for medicine rows |
| `prescriptions` | `(attachment_document_id, profile_id) → medical_documents (id, profile_id)` | `ON DELETE SET NULL (attachment_document_id)` |
| `prescription_medicines` | `profile_id uuid NOT NULL` | copied from the parent prescription |
| `prescription_medicines` | `(prescription_id, profile_id) → prescriptions (id, profile_id)` | `ON DELETE CASCADE` (medicine rows go with the prescription) |
| `prescription_medicines` | `(medication_id, profile_id) → medications (id, profile_id)` | `ON DELETE SET NULL (medication_id)` (written medicine kept) |

Notes:
- `ON DELETE SET NULL (column)` needs PostgreSQL 15+; the shared test project runs **17.12** (Daniel's handoff). A plain `SET NULL` would also null the `NOT NULL` `profile_id` and fail.
- Requires **Mohab** to add `UNIQUE (id, profile_id)` on `medical_documents`.
- With the default `MATCH SIMPLE`, a `NULL` `medication_id` or `attachment_document_id` is not checked, so "not linked" stays allowed.
- Foreign-key actions do not change `version`. The delete RPCs (mine for medications, Mohab's for documents) must therefore **increment the affected prescriptions' `version`** before deleting, so an open prescription form cannot restore a removed link (data plan §7).

### 3.3 No direct client `UPDATE` / `DELETE` on versioned tables
Following Daniel's published contract (`supabase/HANDOFF.md` §7 on `origin/daniel`, 3 Dec 2026):
- Each table has `profile_id uuid not null references public.family_profiles (id) on delete cascade`, `version integer not null default 1 check (version >= 1)`, and `created_at` / `updated_at timestamptz default now()`.
- It uses the three shared triggers, numbered so they run in order: `<table>_10_insert_defaults` (`tg_set_insert_defaults`), `<table>_20_protect_columns` (`tg_protect_columns`, which keeps `id` and `profile_id`), and `<table>_30_bump_version` (`tg_bump_version`, the only version trigger).
- RLS is enabled, with **SELECT and INSERT policies only**: `using (public.has_profile_access(profile_id))` / `with check (public.has_profile_access(profile_id))`.
- `revoke update, delete on public.medications, public.prescriptions, public.prescription_medicines from authenticated;`
- **Direct INSERT:** a new medication may be a plain `insert` under the INSERT policy. Prescriptions and their medicine rows are created **only** through `save_prescription`, so the parent and its rows are saved together. Accordingly, `insert` on `prescription_medicines` is also revoked from `authenticated`.

### 3.4 Restricted RPC functions for versioned writes
Pattern copied from `update_profile_basic`: `require_version(p_expected_version)` → `lock_profile_for_change(profile_id)` (profile row first) → `select … for update` the record → compare `version` → write. `security definer`, `set search_path = ''`, `revoke execute … from public, anon`, `grant execute … to authenticated`.

| Function | Behaviour |
|---|---|
| `update_medication(p_id uuid, p_expected_version int, p_name text, p_dosage text, p_reminder_times time[], p_start date, p_end date) → medications` | schedule fields only; stock untouched; `tg_bump_version` raises `version` |
| `update_medication_stock(p_id uuid, p_expected_version int, p_quantity numeric, p_unit text, p_threshold numeric) → medications` | all three null = "not recorded"; otherwise all three required, `>= 0` |
| `delete_medication(p_id uuid, p_expected_version int) → void` | raises the `version` of prescriptions linked to it, then deletes (the foreign key clears the links) |
| `save_prescription(p_profile_id uuid, p_id uuid, p_expected_version int, p_fields jsonb, p_medicines jsonb) → prescriptions` | `p_id` null = create (version 1). Otherwise locks and checks the version, updates the parent and replaces its medicine rows (`profile_id` copied from the parent). One transaction. The composite foreign keys reject other profiles' medications and documents. |
| `delete_prescription(p_id uuid, p_expected_version int) → void` | the cascade removes the medicine rows; medications and documents are kept |
| `link_prescription_medicine(p_prescription_id uuid, p_expected_version int, p_medicine_id uuid, p_medication_id uuid) → prescriptions` | the parent's version check protects the child row; touches the parent so `tg_bump_version` raises its version |

**Errors:** use Daniel's text tokens and precedence, so his `toSupabaseAppError` maps them unchanged:
1. not signed in → `not_allowed`;
2. bad arguments → `validation:<text>` (before any read);
3. no access, missing, or the profile is pending deletion → `not_found`;
4. access but not allowed → `not_allowed`;
5. version mismatch → `stale_record`.

A cross-profile link raises foreign-key error `23503`, which his mapper turns into `not_found`. In the prescription form that is shown as "the linked schedule/document no longer exists". PostgreSQL 17.12 (test project) supports `ON DELETE SET NULL (column)`.

### 3.5 Reuse the shared document repository
- Prescription attachments are uploaded **only** with `documentRepository.create(...)` (Mohab's storage contract). `save_prescription` receives just `attachment_document_id`. There is no prescription file storage, no second bucket and no copy.
- Reading the attachment: `documentRepository.get(...)` / `getViewUrl(...)` (see `technical-review.md` §6).

### 3.6 Adapter
`src/repositories/supabase/supabaseMedicationRepository.ts` and `supabasePrescriptionRepository.ts` will implement the **existing** `MedicationRepository` / `PrescriptionRepository` interfaces with `select` (RLS) plus the RPCs above, and the error mapping in §3.4. ViewModels and Views do not change. Credentials: only the anon key from `.env`, never a service-role key.

## 4. What I need from Mohab (documents)

Exact method signatures (used and proposed) are in `technical-review.md` §6. Appointment reminders should use the `mf-apt:` prefix (§7 there).

| Need | Current state | Contract I use |
|---|---|---|
| Upload one file as a medical document | `documentRepository.create(profileId, details, file)` exists (demo) | I call it with category `prescription`, title `Prescription — <doctor>`, date = visit date |
| List the profile's documents | `documentRepository.list(profileId)` | Used for "Link an existing medical document" |
| Deleting a document clears prescription links | Demo does this, but **does not increase the prescription's version** | Please increase `prescriptions.version` when clearing the link (data plan §7), so an open prescription form cannot restore it |
| Opening one specific document | The Documents page is mode-based, with no deep link | I link to `/profiles/<id>/documents`. A route param such as `?documentId=` would let me open the exact file |
| Signed URL for private files | Not yet | `AttachmentPreview` needs a viewable URI. Please expose e.g. `documentRepository.getViewUrl(doc)` |
| Version check on document edit/delete | Comment in the demo says "Phase 2 adds it" | Needed for FR09 consistency |
| `UNIQUE (id, profile_id)` on `medical_documents` | Not yet | Target of my composite foreign key (§3.2) |
| Document delete RPC increments linked prescriptions' `version` | Not yet | The foreign key `SET NULL` alone does not change the version |

## 5. Reminder identifiers (for Mohab's appointment reminders)

Medication reminders use the identifier prefix `mf-med:<accountId>:<profileId>:`. My code cancels only identifiers with that prefix, or identifiers stored under `medifamily:reminders:<account>:<profile>`. Appointments will use `mf-apt:` (Mohab's review request; tests assert `mf-apt:` reminders survive). Please also use a different AsyncStorage key, so neither module can cancel the other's notifications.

## 6. Coursework items owned by others (status as of this session)

| Item | Owner | Status seen in the repo |
|---|---|---|
| Google API (Calendar export) | Mohab | Not present on `main` / `mazen/medications` |
| Device feature: camera / file picker | Mohab (my prescription form reuses `filePickerService`) | Code exists; device run not verified in this session |
| Device feature: local notifications | Mazen | Code done and unit-tested. **Expo Go on Android cannot run `expo-notifications`** (crash found by Daniel; fixed on 3 Dec: reminders now report "not available in Expo Go on Android" instead of crashing). Delivery needs an Android **development build** or an iOS device; **not verified yet** |
| Persistent storage | Daniel (foundation) + each owner | Only device-local reminder settings persist today |
| FR10 symptoms | Saged | Not present; instructor approval not confirmed |
