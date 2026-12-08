# Profile deletion step 2 – hosted deployment on the test project (8 Dec)

Approved by Mohab (web E2E finished; 25 existing pending profiles treated as a known baseline).
Synthetic accounts and files only. Both deletion flags stay disabled for general use. Auth settings not changed.

## Deployment

| Step | Result |
|---|---|
| Email settings (read only) | sign-ups allowed, email confirmation off; not changed |
| Preflight Part A | all rows true except "no profile pending": 25 profiles from earlier step 1 test runs (baseline, approved) |
| Migration `20261208000100_profile_deletion_step2.sql` (commit `c0f05c0`, file hash checked) | applied in one transaction, no errors; no rows changed |
| Part D | guard trigger fires before `medical_document_check_storage_path`; begin/finish/resume/list_stalled: service role only; list_my_unfinished: authenticated only; internal functions: nobody; all security definer with empty search_path |
| Edge Function `delete-profile` (commit `c0f05c0`, first version) | deployed, Verify JWT on (same as `delete-document`); no extra secret needed |

## Baseline (the 25 profiles that were already pending)

Per profile: id, version, full row, documents, Storage objects, memberships, invitations (md5 fingerprints).
Totals: 25 profiles, 6 documents, 24 Storage objects, 11 memberships.

| When | Total fingerprint |
|---|---|
| Before the migration | `85e1e568b36f908528e637c89b7ae6e2 n=25` |
| After the migration | same |
| After the live tests | same |
| After the UI tests | same |

## Everything else that is not synthetic (snapshot B, count / md5)

| Item | Before | After all tests |
|---|---|---|
| profiles | 76 / 00f4b7be… | same |
| documents | 53 / 0a166929… | same |
| Storage objects | 76 / 48819d0e… | same |
| memberships | 13 / 8f8af8a0… | same |
| invitations | 49 / 689a7b8f… | same |
| appointments | 6 / 506fe5ac… | same |
| health measurements | 14 / e32e57a9… | same |
| Auth users | 118 | 122 (+3 live-test accounts, +1 UI account) |
| retired paths | 10 | 19 (+7 live tests, +2 UI tests: deleted synthetic files) |

## Live tests

`profile-deletion-live-20261208T025141-8158.md`: **23/23 PASS** (L1–L23).

Operator check (Part C, real rows and objects): synthetic accounts 3; profiles, memberships, invitations and
Storage objects left 0; pending profiles 25 (= the baseline, none from this run).

## App with the flag on (local web only, server stopped afterwards)

New synthetic account, signed up on the local app.

| # | Check | Result |
|---|---|---|
| 1 | Delete a profile with one document in the app | PASS: gone; its document then answers 404 from `download-document` |
| 2 | Interrupted deletion (SQL editor, same statement as the script) | PASS: profile hidden, **Deletion not finished** shown after reload and after logging out and in |
| 3 | Simulated 503 on **Finish deleting** | PASS: "The profile is being deleted, but some of its files could not be removed yet. Please try again." Nothing else changed. Without the simulation: **Finish deleting** → gone, section disappears |
| 4 | Stale version (edit in a second tab, delete in the first) | PASS: "This profile was changed by someone else. The latest version has been loaded…", then delete → 200 |
| 5 | Upload and download | PASS: new upload accepted, download through `download-document` returns the PDF |

The 503 was simulated in the browser (the request to `delete-profile` answered 503 `deletion_incomplete`), not by
stopping Storage. The 503 path of the function itself is covered by the unit tests and by L13–L19.
Documents of existing fixture profiles were not opened (the synthetic account has no access to them); upload and
download were checked on a new synthetic document instead. The app's documents screen on this branch is still the
demo version, so the UI test files were added the same way the live script adds them.

Final operator check for the UI account: profiles, memberships and Storage objects left 0; pending profiles 25.

## Not changed

The 25 pending profiles, their data, Auth settings, both flags, and every non-synthetic row and file.
The 4 synthetic accounts stay in Auth until Mohab approves removing them.

## Still blocked

- Cascade check with Mazen's real tables (appointments, measurements, medications, prescriptions) once his migrations exist.
- Final integration with Mohab's documents module in the app (documents screen is still the demo version on this branch).
- Android device check.
- Turning the flags on for general use (needs Mohab's approval).
