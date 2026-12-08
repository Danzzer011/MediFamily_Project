# Profile deletion step 2 – local results (8 Dec 2026)

Status: **draft, not deployed**. Nothing was applied to medifamily-test or any shared database.
Deployment is to be coordinated with Mohab (after his Task 13 deployment, which it depends on).

## What was run

| Check | Result |
|---|---|
| PGlite (Postgres 17, in-process): Daniel's 2 profile migrations + Mohab's 3 medical-documents migrations + step 2 | all 6 apply in order |
| `supabase/tests/profile-deletion-pglite.mjs` scenarios (+ stand-in module tables) | **90 passed, 0 failed** |
| `supabase/tests/profile-deletion-race.mjs` (real PostgreSQL 17.12, two connections) | **9 passed, 0 failed** |
| jest (whole app, incl. `delete-profile/profileDeletionFlow.test.ts`, `profileDeletionErrors.test.ts`) | 110 passed |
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
- ~~Known gap: an upload whose permission check passed just before the profile was deleted can still land after it.~~
  Closed by the upload guard (Mohab's check 1, below).
- If a deletion stops halfway (503) the profile is already hidden; the delete screen shows "try again" and does not reload.
  If the user leaves the screen instead, the operator finishes it (`list_stalled_profile_deletions`, `resume_profile_deletion`,
  then the Storage removal and `finish_profile_deletion`).
- Live script prepared, not run: `supabase/tests/run-profile-deletion-tests.mjs` (L1–L21; the 503 retry stays manual).

## Mohab's checks 1–5 (8 Dec) — local findings

1. **In-flight upload vs finalization.** The gap was real: the upload policy checks access without a lock, so an upload
   checked before `finish` could commit after it. Added trigger `medical_document_a_profile_guard` on `storage.objects`
   (before insert or update of bucket_id, name; medical-documents bucket, uuid folder only): it reads the profile
   `for key share` and refuses (42501 `not_allowed`) when the profile is pending or gone. Its name sorts before Mohab's
   `medical_document_check_storage_path`, so the lock order stays profile → path. On real Postgres with two connections:
   begin waits for an upload in progress and then lists it; an upload during finish waits and is refused after; an
   upload checked before finish is refused after it; no deadlock. With the guard disabled the same race leaves an orphan.
   Change for Mohab's module: a refused upload to a pending/deleted profile now says `not_allowed` (still 42501).
   Defence in depth (if a late file still lands after the profile is deleted, e.g. the guard bypassed): the former
   creator cannot read it (no document row) or link it (profile gone); after 24 hours it is listed by
   `list_orphan_document_objects`, `is_orphan_document_object` agrees, `claim_orphan_document_object` claims and retires
   the name, and after removal the folder is empty and the name cannot be uploaded again (PGlite, check 3c).
2. **Retry and recovery.** The same request (same `expectedVersion`) resumes a pending deletion. For an app restart, the
   creator-only RPC `list_my_unfinished_profile_deletions()` returns the hidden profile with the version to send; the
   profiles page shows "Deletion not finished" with a "Finish deleting" button (only when the user presses it, only with
   `EXPO_PUBLIC_PROFILE_DELETION=enabled`). Members and outsiders get an empty list. The operator path
   (`list_stalled_profile_deletions`, `resume_profile_deletion`) still works.
3. **Orphan claim and maintenance.** Tested with Mohab's real Task 13 migrations: `list_orphan_document_objects`,
   `is_orphan` and `claim_orphan_document_object` skip a pending profile's objects; after the profile is deleted, nothing
   is left to claim. `list_stalled_document_deletions` shows the pending profile's documents (harmless: finishing them
   in either order ends the same, and profile finish still succeeds). Lock analysis: claim takes only the path lock, so
   no cycle with profile → documents → path.
4. **Cascade.** The real appointments / measurements / medications / prescriptions migrations are not in any branch yet,
   so stand-in tables following the shared contract (HANDOFF §7) were used: everything cascades, the prescription
   attachment and medication links (`on delete set null (column)`) work, and the migration refuses to apply if any
   foreign key to `family_profiles` is not ON DELETE CASCADE. **To repeat** with the real schemas (query in HANDOFF §7).
5. **Live plan with Storage errors.** L13–L21 (`--pause-for-sql`): one SQL statement in the test project's SQL editor
   starts the deletion and stops before any file is removed (like a closed app or a Storage failure right after begin)
   and checks that `finish` refuses with `storage_object_present` while files are still in real Storage. Then: profile
   hidden from creator and member, creator's unfinished list has it with the confirmed version, members/outsiders empty,
   uploads into the folder refused, member → 404, wrong version → 409, same request → 200, nothing left, old names
   refused. **Limit:** a real Storage API failure cannot be forced on the hosted project without changing code (the
   function uses one server client for the database and Storage), so the 503 → retry path is checked by simulating the
   503 in the browser (as for Task 13) and by the unit tests of `profileDeletionFlow.ts`.

## Still to do with Mohab (live, medifamily-test)

1. Apply `20261208000100_profile_deletion_step2.sql` after Task 13; deploy `delete-profile`.
2. Run `run-profile-deletion-tests.mjs --run-synthetic <ref> --pause-for-sql` (L1–L21), then the simulated 503 → retry.
3. Repeat the cascade query (HANDOFF §7) once the other modules' migrations are applied.
4. Confirm that readable Storage errors reach the app, then set `EXPO_PUBLIC_PROFILE_DELETION=enabled`.
