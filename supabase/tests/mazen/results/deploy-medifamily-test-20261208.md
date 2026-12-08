# Mazen's migrations on the test project (8 Dec), runbook at b7a2f50

Mohab approved the deployment. Daniel applied it. Synthetic data only, and both deletion flags are still disabled.

| Step | Result |
|---|---|
| 1. Tables before | PASS: medications, prescriptions and prescription_medicines were not present. Before snapshot saved (18 rows). |
| 2a. `20261208120000_medications_and_stock.sql` | PASS: applied as one transaction (`begin` + file + `commit`). "Success. No rows returned" |
| 2b. `20261208120100_prescriptions.sql` | PASS: applied as one transaction. SHA-256 of the editor text matched the file. Its own cascade self-check passed |
| 3. `post-deploy-checks.sql` | PASS: 12/12 rows are true. There are 8 FKs to family_profiles, all CASCADE |
| 4. `deploy-snapshot.sql` after | PASS: all 18 rows match the before snapshot exactly (functions md5, row counts, schema md5 including symptoms) |
| 5. Cascade check (Daniel) | PASS: 0 FKs to family_profiles that are not CASCADE. medications and prescriptions are CASCADE to family_profiles. prescription_medicines is CASCADE to prescriptions. The two link FKs are SET NULL (link column only) |
| 6. `run-live-prescription-checks.mjs` | **STOPPED in preflight, no fixtures created.** See below |

## Error in step 6

Output: `The prescriptions table is not available. Apply the migrations first. No fixtures were created.` (exit 1)

Cause: the preflight probe runs as anon (`newClient().from('prescriptions').select('id')`). The migration revokes all anon
access by design (post-check row 8), so PostgREST returns `42501 permission denied for table prescriptions`. The same
probe gives 42501 on medications and symptoms. The tables exist, and anon is simply denied.

Suggested fix (Mazen's file): run the probe after `makeUser` using `A.client`, or treat error code `42501` as "table
exists" and stop only on `42P01` / `PGRST205`. After the fix, Daniel reruns the script from step 6 only. The
migrations don't need to run again.
