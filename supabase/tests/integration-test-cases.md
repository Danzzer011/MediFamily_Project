# Integration test cases: profiles, health information and sharing

Status: **executed on `medifamily-test` after both migrations: 40 passed, 0 failed; case 32 manual, passed in the
dashboard** (report `results/integration-20261202T235059-57ad.md`). Database-only checks (shared triggers, privileges,
RLS, function owners) are in `shared-triggers-and-privileges-test.sql`, run in the SQL Editor: 16/16 pass
(`results/db-checks-20261203.md`). Automated by `node supabase/tests/run-integration-tests.mjs`. Run against a
separate Supabase **test** project (not the shared one), using ordinary user accounts and the
publishable key only — never the secret / service-role key.

## Setup

1. Create a test project, run `supabase/migrations/20261202000000_profiles_and_sharing.sql`, turn off "Confirm email".
2. Register four accounts in the app (synthetic data only):
   - **A** creator, **B** shared member, **C** pending invitee, **D** unrelated user.
3. As A, create profile **P** ("Test Person", 1980-01-01). Note its id and version (1).
4. As A, invite B and C. As B, accept. Leave C's invitation pending.
5. "Unauthenticated" means calling with the publishable key and no login.

Direct table calls (rows marked *direct*) are made with supabase-js signed in as that user, e.g.
`supabase.from('family_profiles').update({ name: 'X' }).eq('id', P)`. They are not reachable from the UI.

## Cases

| # | Who | Action | Expected |
|---|-----|--------|----------|
| 1 | A | List profiles | P listed, `isCreator: true` |
| 2 | B | List profiles | P listed, `isCreator: false` |
| 3 | C | List profiles | P **not** listed; C sees one pending invitation for P |
| 4 | D | List profiles / read P by id | Nothing returned; reading P gives `not_found` |
| 5 | Unauthenticated | Select `family_profiles`, `profile_members`, `profile_invitations` | Permission denied / empty |
| 6 | Unauthenticated | Call `update_profile_basic`, `invite_by_email`, `list_profile_members` | Permission denied |
| 7 | A | Edit P's name with version 1 | Saved; version becomes 2 |
| 8 | B | Edit P's health information with the current version | Saved; version + 1; A sees the change |
| 9 | B | Edit P again with the old version | `stale_record` ("reload") |
| 10 | A | Edit P with version `null`, `0` or `-1` | `validation` (a valid version is required); nothing saved |
| 11 | C, D | `update_profile_basic` / `update_profile_health` on P | `not_found`; nothing saved |
| 12 | A, B | *direct* `update` on `family_profiles` | Permission denied; nothing changed |
| 13 | A, B | *direct* `delete` on `family_profiles` | Permission denied; P still exists |
| 14 | A, B | *direct* `update` / `insert` / `delete` on `profile_invitations` | Permission denied |
| 15 | B | *direct* `insert` into `profile_members` for D | Permission denied |
| 16 | A | *direct* `insert` a profile with `creator_id` = B, `version` = 9, `deletion_pending` = true | Row created with creator A, version 1, not pending |
| 17 | A | Create a profile with time zone `Not/AZone` | `validation`; no row |
| 18 | A | Save an emergency contact with an empty phone; date of birth tomorrow | `validation`; nothing saved |
| 19 | A | Invite B again (already a member); invite C again (pending); invite A; invite unknown email | Each rejected with its own `validation` message |
| 20 | B | Invite D to P; cancel C's invitation | `not_allowed`; `not_found` |
| 21 | D | Accept C's invitation; cancel C's invitation | `not_found` both times |
| 22 | C | Accept with an old version, then with `null` | `stale_record`; `validation` |
| 23 | C | Accept with the current version | C becomes a member; P appears for C; no new profile row (count unchanged) |
| 24 | A | Revoke B with `revoke_member` | B can no longer list, read, edit or call `list_profile_members` for P (`not_found`) |
| 25 | B (revoked) | Edit P with the current version | `not_found` |
| 26 | C | Leave P with `leave_profile` | C loses access; P and its data unchanged for A |
| 27 | A | `leave_profile` on own profile (creator) | `not_allowed`; A keeps access |
| 28 | B (re-invited, accepted) | `request_profile_deletion` on P | `not_allowed`; P unchanged |
| 29 | A | `request_profile_deletion` with an old version or `null` | `stale_record`; `validation` |
| 30 | A | `request_profile_deletion` with the current version | P disappears for A and B; pending invitations for P cancelled |
| 31 | A, B, C, D | After 30: read P, edit P, list members, invite to P, accept an earlier invitation to P | `not_found` / not visible in every case (the cancelled invitation also gives `not_found`, not `stale_record`) |
| 32 | Admin (dashboard) | Delete account A while A still created profiles | Blocked by `on delete restrict` |
| 33 | D | Call `is_invited_profile_active`, `has_profile_access`, `is_profile_creator`, `is_profile_member` for P and for a random id; call the old `is_profile_active` | `false` for both ids (no way to tell P exists); `is_profile_active` no longer exists |
| 34 | A | Save each contact in `emergency-contact-cases.json` | The server accepts exactly the cases the app accepts (same file is checked by `src/models/contactValidation.test.ts`) |
| 35 | A | Save contacts with a number as phone, a number as name, an extra field, a plain string, or a missing phone | `validation` each |
| 36 | A + C | 5 rounds: C accepts while A requests deletion of the same fresh profile, at the same time | No deadlock error. Each round is labelled: accept-before-delete (access was granted, then removed by the deletion) or delete-before-accept (the accept is rejected). In both, C has no access once the deletion is done. This shows no access remains after deletion, not that access was never granted. |
| 37 | A, B | Direct `DELETE` on `profile_members` (revoke / leave without the functions) | Permission denied both; B is still a member |
| 38 | B (member) | `revoke_member` on D and on A | `not_allowed` both |
| 39 | D, A | `leave_profile` / `revoke_member` on a profile D cannot access, and on a random id | `not_found` each |
| 40 | A | `revoke_member` on C (already left), on A (creator), with no user | `stale_record`; `validation`; `validation` |
| 41 | B, A | After deletion: `leave_profile`, `revoke_member` | `not_found` both |

## Known incomplete behaviour (expected, not a failure)

- Case 30 only hides the profile (step 1 of deletion). Its records and files stay in the
  database marked `deletion_pending` until step 2 (Storage cleanup, then row deletion) is
  added with the medical documents module.
