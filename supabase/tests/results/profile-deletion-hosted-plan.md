# Profile deletion step 2 – hosted deployment and live test plan (medifamily-test)

Conditional approval from Mohab (8 Dec). **Start only after Mohab confirms the web E2E tests have finished.**
Both deletion flags stay disabled for general use. Synthetic accounts and files only; existing data is never changed.
**Stop** at any failed preflight row, any migration error, or any change in snapshot B that is not synthetic data.

SQL: `supabase/tests/profile-deletion-hosted-checks.sql` (read only). Script: `supabase/tests/run-profile-deletion-tests.mjs`.

## 1. Preflight (SQL editor, read only)

1. Part A: every row `ok = true`. Note the foreign key list and the triggers on `storage.objects`.
2. Part B: save the snapshot (counts only) as **before**.

## 2. Apply the migration

1. SQL editor: `begin;` + the whole of `supabase/migrations/20261208000100_profile_deletion_step2.sql` + `commit;`.
   The migration checks itself at the end (privileges, cascade keys, trigger order) and rolls back if anything is wrong.
2. Part D: guard trigger listed before `medical_document_check_storage_path`; privileges as expected.
3. Part B again: identical to **before** (the migration changes no rows).

## 3. Deploy the Edge Function

Dashboard → Edge Functions → new function `delete-profile`, files `index.ts` and `profileDeletionFlow.ts` from
`supabase/functions/delete-profile/`, **Verify JWT on** (same settings and secrets as `delete-document`).
Quick check: a call without a token → 401 (that is L1).

## 4. Live script (L1–L23)

```
node supabase/tests/run-profile-deletion-tests.mjs --run-synthetic <test project ref> --pause-for-sql
```

- Uses `.env.local` (test project URL + publishable key only). Needs sign-up without email confirmation on the test project.
- When it pauses: run the statement from the file it names in the SQL editor, then press Enter.
- Results: `supabase/tests/results/profile-deletion-live-<run>.md` (no ids, paths, keys or host).

| # | Checks |
|---|---|
| L1–L6 | no token 401, bad body 400, member 403, outsider 404, wrong version 409; nothing changed |
| L7–L12 | creator 200 (2 documents + 1 upload without a row); everything gone; old and new uploads refused; repeat 404; empty profile 200 |
| L13–L21 | interrupted deletion (finish refused while files exist); hidden from all; creator's unfinished list; uploads refused; member 404; wrong version 409; retry 200; nothing left; old names refused |
| L22–L23 | control profile S unchanged by the other deletions; new upload into a live profile works; S deleted |

## 5. Operator checks (real rows and objects, not RLS)

1. Part C with the run id: synthetic accounts 3; profiles, memberships, invitations, Storage objects, pending profiles all 0.
2. Part B again: identical to **before**.

## 6. App with the flag on (isolated: local web only, never `.env.local` or a build)

```
$env:EXPO_PUBLIC_PROFILE_DELETION='enabled'; npx expo start --web --clear
```

With a new synthetic account (the person testing signs in themselves), a profile with one document:

1. Delete it in the app → gone; confirm with Part C, using that account's email instead of the `mf-pdel-` pattern.
2. Second profile: start the deletion and stop it (SQL editor, same statement as the script's pause, with this account's
   ids) → reload: profile not listed, **Deletion not finished** shown → log out and in: still shown.
3. Browser dev tools → Network → block `*/functions/v1/delete-profile` → **Finish deleting** → readable "try again"
   message, nothing else changes → unblock → **Finish deleting** → gone, section disappears.
4. Stale version: open a profile in two tabs, edit in one, delete in the other → "changed by someone else", reloaded.
5. Existing documents: open an existing document of a fixture profile (read only) → it opens (Mohab's download path).

Stop the web server afterwards; the flag is gone with that terminal.

## 7. Report (one message to Mohab)

Deployment status (migration applied, function version), preflight rows, L1–L23 PASS/FAIL/BLOCKED, operator checks,
snapshot before/after, UI steps 1–5, remaining blockers (Mazen's cascade, final integration, Android).
The 3 + 1 synthetic accounts stay in Auth until Mohab approves removing them.
