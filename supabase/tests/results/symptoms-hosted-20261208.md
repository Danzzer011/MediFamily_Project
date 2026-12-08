# Symptoms (FR10, core migration) – deployment on the test project (8 Dec)

Conditional approval from Mohab: core symptoms migration after preflight; voice migration held. Saged was offline, so
his file was applied unchanged under the agreed new name; he renames it in his branch when he is back.
Synthetic accounts and rows only. Foundation migrations not reapplied. Both deletion flags stay disabled.

## Migration name and order

| Version | File | Status |
|---|---|---|
| 20261207000100 | `appointments.sql` (Mohab) | already applied; Saged's old voice name clashed with it |
| 20261208120000 / 20261208120100 | Mazen's medications / prescriptions | final (Mazen confirmed), not applied yet |
| **20261208130000** | **`symptoms.sql`** (Saged, was `20261207000000_symptoms.sql`) | **applied** |
| 20261208130100 | `symptom_voice.sql` (Saged, was `20261207000100_symptom_voice.sql`) | **held**, not applied |

Applied file md5 `73f0d29d0fef6bcb731223851c2d222d` (identical to the file Saged sent). Saged: please check your
branch's file has the same hash after renaming; if it differs, it must be reviewed again before anything else runs.

## Steps

| Step | Result |
|---|---|
| Preflight (read only) | all 8 rows true: helpers present, step 2 present, no symptoms table / functions yet, no voice bucket or policies, every FK to `family_profiles` is CASCADE, 25 pending profiles (baseline) |
| Tables before | medical_documents, appointments, health_measurements present; medications, prescriptions, symptoms not present |
| Apply | one transaction (`begin` + file + self-check + `commit`): success. The self-check (cascade, RLS, privileges) would have rolled everything back on any mismatch |
| Post-check (read only) | all 11 rows true: RLS on; FK CASCADE; every FK to `family_profiles` still CASCADE; policies SELECT + INSERT for authenticated only; authenticated has no UPDATE/DELETE/TRUNCATE; anon has no access; triggers 10/20/30 in order; both functions security definer with empty search_path, authenticated only; no voice bucket; table empty |
| Live checks | `symptoms-live-20261208T141729-a154.md`: **14/14 PASS** (Y1–Y14) |
| Operator check | synthetic accounts 3; profiles, memberships, invitations left 0; `symptoms` rows 0 |

## Live checks (summary)

- Insert: version forced to 1; invalid severity, empty name and unknown body area refused.
- Access: member sees, outsider and anon do not; outsider insert refused by RLS.
- No direct UPDATE/DELETE from the app; changes only through `update_symptom` / `delete_symptom`.
- Versions: stale version → `stale_record`; outsider → `not_found`; wrong profile for a symptom → `stale_record`.
- Revoking a member: they immediately see 0 symptoms and cannot change them (`not_found`).
- Profile deletion (`delete-profile`, step 2): 200, the profile and its symptoms are gone (cascade).

## Snapshot of everything not synthetic (count / md5)

| Item | Before | After |
|---|---|---|
| pending profiles | 25 / f0a07b4b… | same |
| profiles | 6 / a5a8950f… | same |
| members | 0 | same |
| invitations | 3 / 7f587660… | same |
| documents | 5 / 8ade73bc… | same |
| Storage objects (all buckets) | 7 / cf220907… | same |
| Storage buckets | 1 / ddf275b3… | same |
| appointments, measurements | 0 | same |
| retired paths | 19 | same |
| Auth users | 140 | 143 (+3 synthetic test accounts) |

## Voice migration – held (open points)

- Scope: T2SEMA FR10 lists name, severity, date/time, duration and optional notes; no voice recording. Needs Mohab's /
  the instructor's decision. (`body_area` in the core table is also beyond the plan's field list; harmless.)
- If kept, before it can be applied: audio removed when a symptom is deleted; profile deletion also removes
  `symptom-voice` files (needs a change to step 2 and `delete-profile`, new deployment, Mohab's approval); short-lived
  links or downloads through an Edge Function so a revoked member cannot reuse an old link; an upload racing a
  deletion must not leave a file behind.
- Already compatible: voice policies are limited to `symptom-voice`; Mohab's document trigger and policies are limited
  to `medical-documents`, so neither affects the other.

## Not changed

Foundation migrations, existing rows and files, the 25 pending profiles, Auth settings, both flags.
The 3 new synthetic accounts stay in Auth until removal is approved.
