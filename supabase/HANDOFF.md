# MediFamily Phase 2 – Supabase foundation handoff (Daniel)

Updated 3 Dec 2026. Branch `daniel`, based on `aaf6035` (current `main`).
Commits: **foundation checkpoint** (v5, tested) and **shared helpers + membership RPCs** (this round) – see `git log`.
No credentials anywhere in the repository or the ZIP: no `.env.local`, keys, passwords or tokens; the test project's
URL and publishable key are shared privately in the team channel.

## 1. Environment

- PostgreSQL on `medifamily-test`: **PostgreSQL 17.12** (aarch64-unknown-linux-gnu, gcc 15.2.0, 64-bit).
- Test project `medifamily-test` (org "MediFamily", free tier, Ireland). "Confirm email" is off.
- Setup: copy `.env.example` → `.env.local` (git-ignored), set `EXPO_PUBLIC_DATA_SOURCE=supabase`,
  `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Only the publishable key; never the secret key.
- Without `.env.local` (or `EXPO_PUBLIC_DATA_SOURCE=demo`) the app runs on Phase 1 demo data.
- Phones: use **Expo Go 57.0.9** (SDK 57). The store version is for SDK 58 and will not open the project.

## 2. Dependency changes (still Expo SDK 57)

- `@supabase/supabase-js` ^2.120.0
- `expo-secure-store` ~57.0.4 (+ plugin in `app.json`), `expo-crypto` ~57.0.4, `aes-js` 3.1.2, dev `@types/aes-js` 3.1.4
  – encrypted login session on phones.
- No other dependency changed.

## 3. Migrations and order

| Order | File | Applied to medifamily-test |
|---|---|---|
| 1 | `supabase/migrations/20261202000000_profiles_and_sharing.sql` | yes (2 Dec) – unchanged since |
| 2 | `supabase/migrations/20261202000100_shared_helpers_and_membership_rpcs.sql` | yes (3 Dec) |
| 3+ | each module's own migration, **later timestamp** (e.g. `20261203…_appointments.sql`) | – |
| after Mohab's Task 13 | `supabase/migrations/20261208000100_profile_deletion_step2.sql` + Edge Function `supabase/functions/delete-profile` | **no** – draft, deploy together with Mohab |

Applied to the test project only, not to any shared database.

## 4. Shared access helpers (migration 1)

All `language sql stable security definer set search_path = ''`, executable by `authenticated` only, and a profile with
`deletion_pending = true` counts as inaccessible.

```sql
public.is_profile_creator(p_profile_id uuid) returns boolean
public.is_profile_member(p_profile_id uuid) returns boolean
public.has_profile_access(p_profile_id uuid) returns boolean        -- creator OR member: use this in your RLS
public.is_invited_profile_active(p_profile_id uuid) returns boolean -- invitations only
public.require_version(p_expected_version integer) returns void     -- 'validation:…' if null or < 1
```

Internal (not executable by the app): `public.lock_profile_for_change(p_profile_id uuid) returns public.family_profiles`
– locks the profile row `for update`, `not_found` if missing, pending deletion or no access.

## 5. Shared trigger functions (migration 2)

| Function | When | What it does |
|---|---|---|
| `public.tg_set_insert_defaults()` | before insert | `version = 1`, `created_at = updated_at = now()`, `deletion_pending = false` |
| `public.tg_protect_columns(extra…)` | before update | keeps old `id`, `profile_id`, `created_at`, `created_by`, `creator_id`, `storage_path`, `original_file_name`, `mime_type`, plus any column names passed as trigger arguments; a `deletion_pending` that is true stays true |
| `public.tg_bump_version()` | before update | `version = old.version + 1` (the app's value is ignored), `updated_at = now()` |

- Each function only touches columns the table actually has (it reads the row as JSON), so they work on tables with
  different column sets – no "column does not exist" errors.
- `set search_path = ''`, not security definer, `EXECUTE` revoked from `public`, `anon`, `authenticated`
  (Postgres checks EXECUTE when a trigger is created, not when it fires).
- **Not attached to `family_profiles` or `profile_invitations`**: they keep their own triggers, and adding these would raise
  the version twice.

How a module attaches them (attach each once; `tg_bump_version` must be the table's only version trigger; the number
prefixes fix the order, because Postgres runs same-kind triggers in name order):

```sql
create trigger appointments_10_insert_defaults before insert on public.appointments
  for each row execute function public.tg_set_insert_defaults();
create trigger appointments_20_protect_columns before update on public.appointments
  for each row execute function public.tg_protect_columns();            -- or ('linked_document_id')
create trigger appointments_30_bump_version before update on public.appointments
  for each row execute function public.tg_bump_version();
```

> **Warning – never protect a foreign key column that the database clears itself.** Do not pass a column that has
> `ON DELETE SET NULL` (for example `prescriptions.attachment_document_id`, which points at `medical_documents`) to
> `tg_protect_columns`. When the referenced row is deleted, Postgres clears that column with an UPDATE, the trigger would
> put the old value back, and Postgres does not re-check the foreign key after a BEFORE trigger changes a referential
> action – the prescription would keep pointing at a deleted document. Protect such a column in the module's update RPC
> instead (reject or ignore changes there). `tg_bump_version` is fine on that table: clearing the link raises the version.
> Check: `select tgname, encode(tgargs, 'escape') from pg_trigger where tgrelid = 'public.prescriptions'::regclass and not tgisinternal;`
> must not list `attachment_document_id`.

## 6. Server functions (RPCs) the app calls

Migration 1: `update_profile_basic(uuid, integer, text, date)`, `update_profile_health(uuid, integer, text, text, text, text, jsonb)`,
`request_profile_deletion(uuid, integer)`, `invite_by_email(uuid, text)`, `respond_to_invitation(uuid, integer, boolean)`,
`cancel_invitation(uuid, integer)`, `list_profile_members(uuid)`.

Migration 2:

| RPC | Rules |
|---|---|
| `public.leave_profile(p_profile_id uuid)` | member removes own access; creator → `not_allowed`; no access / missing / pending deletion → `not_found` |
| `public.revoke_member(p_profile_id uuid, p_user_id uuid)` | creator only (member → `not_allowed`); no access / missing / pending deletion → `not_found`; `p_user_id` null or the creator → `validation`; person already left → `stale_record` (the creator still has the profile, so not `not_found`) |

Both lock the profile row first (via `lock_profile_for_change`), then the membership row – the same lock order as
everywhere else. Direct `DELETE` on `profile_members` is revoked and its policy dropped: the app can only read it.
`respond_to_invitation` now checks "profile gone or pending deletion" before status/version, so it always answers
`not_found` for such a profile (case 31 consistency fix).

### Error precedence (cases 10, 11, 25, 27, 31)

1. Not signed in → `not_allowed` (anon cannot execute the RPCs at all – case 6).
2. Bad arguments (version null/≤ 0, missing choice, missing user) → `validation`, **before** any record is read, so it
   reveals nothing (case 10 for an outsider).
3. No access, missing or pending deletion → `not_found` (cases 11, 25, 31, 39, 41 – outsider and revoked member look the same).
4. Access but not allowed (member doing a creator action; creator leaving) → `not_allowed` (cases 20, 27, 28, 38).
5. Version mismatch / record changed meanwhile → `stale_record` (cases 9, 22, 29, 40).

## 7. Shared contract for the other modules

- New tables: `profile_id uuid not null references public.family_profiles (id) on delete cascade`, plus
  `version integer not null default 1 check (version >= 1)`, `created_at`, `updated_at` (timestamptz, default now()),
  and the three shared triggers above.
- RLS enabled, with module-specific **SELECT and INSERT** policies only:
  `using (public.has_profile_access(profile_id))` / `with check (public.has_profile_access(profile_id))`.
- **No direct client UPDATE or DELETE** on the new tables: `revoke update, delete on public.<table> from authenticated;`
  changes go through RPCs that follow `update_profile_basic`: `require_version` → `lock_profile_for_change` (profile
  first) → lock the row → compare version → update.
- **The `on delete cascade` is required**: profile deletion step 2 removes the profile row and relies on it. A
  `restrict` / `no action` foreign key to `family_profiles` would leave a deleted profile pending forever (503). Check:
  `select conrelid::regclass from pg_constraint where contype = 'f' and confrelid = 'public.family_profiles'::regclass and confdeltype <> 'c';`
  (must return no rows).
- Works for `medical_documents`, `appointments`, `health_measurements`, `medications`, `prescriptions`, `symptoms`:
  sharing, revoking and deletion then apply to every module at once.
- **Storage** (confirmed 3 Dec): private bucket **`medical-documents`**, object path **`{profile_id}/{upload_id}/{file_name}`**.
  Policy on `storage.objects`:
  `bucket_id = 'medical-documents' and public.has_profile_access(((storage.foldername(name))[1])::uuid)`.
  The bucket itself is not created by these migrations (documents module).
- **File types** (confirmed 3 Dec), exactly: `image/jpeg`, `image/png`, `image/heic`, `image/webp`, `application/pdf`.
  - The client validation normalises `image/jpg` to `image/jpeg` before checking and saving.
  - `image/heif` is **not** supported.
  - Maximum file size **10 MiB = 10,485,760 bytes** (bucket limit and client check).
- **Revoking someone who already left** returns `stale_record` (confirmed 3 Dec).
- **RLS enabled, not forced – documented deviation** (confirmed 3 Dec): RLS is enabled without `FORCE` on
  `family_profiles`, `profile_members`, `profile_invitations`. The security definer functions are owned by `postgres`
  (superuser = false, **bypassrls = true**), so `FORCE ROW LEVEL SECURITY` would not change what `anon`/`authenticated`
  can do and would not affect the functions. Kept without FORCE for the current implementation; new module tables follow
  the same rule unless the team changes it.

## 8. App side

- `src/config/supabase.ts` – `getSupabase()` (one shared client, created on first use) and `requireUserId()`.
- `src/repositories/supabase/supabaseErrors.ts` – `toSupabaseAppError(error)` and `unwrap(result)`:
  `stale_record` / `not_allowed` / `not_found` / `validation:<text>` from our functions; network → `offline`;
  expired or missing login (`PGRST301`, `PGRST303`, "JWT expired", `session_expired`, `refresh_token_not_found`, …) →
  `auth` "Your session has ended. Please log in again."; `42501` → `not_allowed`; foreign key `23503` → `not_found`;
  `23514`/`23505`/`23502` → `validation`; invalid input `22P02`/`22007`/`22008`/`22003`/`22001`/`22023` → `validation`;
  `57014` (statement cancelled, e.g. statement timeout while waiting for a lock) → `unknown` with
  "The server took too long and stopped this request. Nothing was changed. Please try again." – decided by the code
  only, never treated as offline or a login problem, and never retried automatically (the user decides).
- `supabaseSharingRepository` – `revokeMember` / `leaveProfile` call the new RPCs.
- `src/config/dataSource.ts` – `DATA_SOURCE` demo/supabase switch; both modes work. The demo-data notice shows only in
  demo mode on my screens; other modules keep it until they move to Supabase (`dataSource={DATA_SOURCE}`).
- Phones: login session encrypted (AES-256 key in `expo-secure-store`, encrypted session in AsyncStorage).
- Access lost while a page is open → "You no longer have access to this profile…" + Back to profiles.

## 9. Test results (actual runs)

| What | Result | Evidence |
|---|---|---|
| Unit tests | **55/55** | `npx jest` |
| TypeScript, lint | pass | `npx tsc --noEmit`, `npx expo lint` |
| Integration (both migrations, 4 synthetic accounts, publishable key) | **40 passed, 0 failed**, case 32 manual | `supabase/tests/results/integration-20261202T235059-57ad.md` |
| Case 32 (dashboard) | **PASS** – user who still owns a profile cannot be deleted | `supabase/tests/results/app-tests-20261202.md` |
| Shared triggers, privileges, RLS, owners (SQL Editor) | **16/16** | `supabase/tests/results/db-checks-20261203.md` |
| App tests (web, two browsers) | **18/18** | `supabase/tests/results/app-tests-20261202.md` |
| Phone (Expo Go, Android) | **3/3** | `supabase/tests/results/phone-tests-20261203.md` |

- New integration cases: 37 (direct DELETE on `profile_members` denied), 38 (member cannot revoke), 39 (no access /
  missing → `not_found`), 40 (already left → `stale_record`; creator/no user → `validation`), 41 (after deletion → `not_found`).
- Case 36 (accept vs delete, 5 rounds): last run had **2 accept-before-delete** (access granted, then removed) and
  **3 delete-before-accept** (accept rejected with `not_found`); no deadlock; C had no access after deletion in every round.
- Case 31: now `not_found` for every action after deletion, including accepting the cancelled invitation.

## 10. Known limitations

- **Profile deletion step 2 is written but not deployed.** Migration `20261208000100_profile_deletion_step2.sql` and the
  `delete-profile` Edge Function follow Mohab's document deletion contract (retired paths, path lock 13006, profile ->
  documents -> paths lock order, pending first, Storage API removal, finish refuses while a file is left). Service role only:
  `begin_profile_deletion(actor, profile, version)` (creator; retry = same request, version = pending − 1),
  `finish_profile_deletion(profile)` (`deleted` / `already_deleted` / `storage_object_present`), operator
  `resume_profile_deletion(profile)` and `list_stalled_profile_deletions(interval)`. The app uses it only with
  `EXPO_PUBLIC_PROFILE_DELETION=enabled`; until then deletion stays step 1 (hide + cancel invitations, not called permanent).
  Also: upload guard trigger `medical_document_a_profile_guard` on `storage.objects` (refuses uploads into a pending or
  deleted profile's folder) and the creator RPC `list_my_unfinished_profile_deletions()` (the app's "Finish deleting").
  Checked locally in PGlite (81 scenarios) and on real PostgreSQL 17 for the upload race (9); no live run yet.
- **Expo Go on Android** crashes on `expo-notifications` (`src/services/notificationService.ts`, in `main` since `075eec4`,
  "ExpoTopicSubscriptionModule"), so profile details, sharing and medications do not open there. Not from this foundation;
  owner of notifications to check.
- Phone session encryption uses AES-CTR with a check value: detects a wrong key or damaged data, not a full signature.
- `updated_at` "refreshed" is checked inside one transaction (`now()` does not move there); the version checks prove the
  update trigger ran.
- Other modules still use demo data.
