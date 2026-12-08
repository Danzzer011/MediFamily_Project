# Profile deletion step 2 – local results (8 Dec 2026)

Status: **draft, not deployed**. Nothing was applied to medifamily-test or any shared database.
Deployment is to be coordinated with Mohab (after his Task 13 deployment, which it depends on).

## What was run

| Check | Result |
|---|---|
| PGlite (Postgres 17, in-process): Daniel's 2 profile migrations + Mohab's 3 medical-documents migrations + step 2 | all 6 apply in order |
| `supabase/tests/profile-deletion-pglite.mjs` scenarios | **51 passed, 0 failed** |
| jest (whole app, incl. `delete-profile/profileDeletionFlow.test.ts`, `profileDeletionErrors.test.ts`) | 106 passed |
| `tsc --noEmit`, `eslint .` | clean (Deno entry points `supabase/functions/**/index.ts` excluded; their logic is in tested files) |

Auth and Storage are stubbed in PGlite (auth.uid() from a setting; storage.objects as a plain table). Supabase's real
Storage API, policies and the Edge Function runtime were **not** exercised.

## Scenarios covered (PGlite)

- Privileges: anon/authenticated cannot call begin/finish; nobody (not even service_role) can call the two internal functions;
  clients cannot read retired paths.
- Refusals before any change: no actor → not_allowed; null version/profile → validation; member → not_allowed; pending invitee,
  unknown profile → not_found; wrong version → stale_record; finish/resume on a live profile → not_allowed.
- Begin: returns every object in the profile folder (documents, a zero-byte folder marker, an orphan upload), sorted; profile
  pending (version + 1); pending invitations cancelled; documents pending; every name retired; other profiles untouched;
  members lose access; new documents refused; a retired name cannot be uploaded again.
- Retry: same request (version = pending − 1) resumes; the pending version or a member → refused; retries do not raise the version.
- Finish refuses while any object is left (including an upload that arrived late); operator resume lists and retires it;
  stalled list shows the profile with counts.
- Finish → deleted; profile, members, invitations and documents gone; retired names stay retired; finish again → already_deleted.
- A document already pending from an interrupted document deletion is handled (its version is not raised again).
- Empty profile; batched retirement (more = true, then false) finishing correctly.

## Review after the first draft (8 Dec)

- Folder match uses `name like '<profile_id>/%'` (exact: the upload policy only allows the lower-case uuid folder, and a
  uuid has no LIKE wildcards), so the name index of `storage.objects` can be used.
- The migration now refuses to apply if any foreign key to `family_profiles` is not `ON DELETE CASCADE` (a restrict key
  would leave a deleted profile pending forever). HANDOFF §7 says so for new module tables.
- Known gap (Storage, not this migration): an upload whose permission check passed just before the profile was deleted can
  still land after it. It is then an orphan in a folder without a profile, for the orphan cleanup.
- If a deletion stops halfway (503) the profile is already hidden; the delete screen shows "try again" and does not reload.
  If the user leaves the screen instead, the operator finishes it (`list_stalled_profile_deletions`, `resume_profile_deletion`,
  then the Storage removal and `finish_profile_deletion`).
- Live script prepared, not run: `supabase/tests/run-profile-deletion-tests.mjs` (L1–L12; the 503 retry stays manual).

## Still to do with Mohab (live, medifamily-test)

1. Apply `20261208000100_profile_deletion_step2.sql` after Task 13; deploy `delete-profile`.
2. Live checks with synthetic users A (creator) and B (member): member → 403; outsider → 404; stale → 409; creator with
   2 documents → 200 and bucket folder empty; re-upload to an old name refused; Storage outage → 503 then same request → 200.
3. Confirm that readable Storage errors reach the app, then set `EXPO_PUBLIC_PROFILE_DELETION=enabled`.
