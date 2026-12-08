# Mazen's database checks (medications, prescriptions draft)

## Local emulation (runs now, no Supabase needed)

PostgreSQL 17 in WebAssembly ([PGlite](https://pglite.dev)), **not** Supabase. It stands in for
`auth.uid()`, the `anon` / `authenticated` roles and Supabase's default table grants, runs Daniel's
two migrations plus the medication migration (and the prescriptions draft), then the scenarios as
real non-superuser roles under row-level security.

PGlite is **not** a project dependency. Install it in a throw-away folder:

```
mkdir %TEMP%\mf-pg && cd %TEMP%\mf-pg && npm init -y && npm install @electric-sql/pglite@0.3.14
copy <repo>\supabase\tests\mazen\*.mjs .
node run-local-medication-db-tests.mjs <repo> medications.md
node run-local-prescription-db-tests.mjs <repo> prescriptions.md
```

| Script | Covers | Last result |
|---|---|---|
| `run-local-medication-db-tests.mjs` | persistence and server-managed fields, creator / member / pending invitee / outsider / revoked member / anon, direct UPDATE/DELETE denied, stale updates and deletes, invalid and cleared stock, invalid schedules, profile pending deletion | 50/50 (`results/medications-local-20261208.md`) |
| `run-local-prescription-db-tests.mjs` | Mohab's 5 attachment checks against a **stand-in** `medical_documents` table, versions, same-profile links, atomic save, deletion rules, access, direct writes | 42/42 (`results/prescriptions-draft-local-20261208.md`) |
| `run-local-prescription-db-tests-real-docs.mjs <repo> <out.md> <mohab-migrations-dir>` | the same scenarios on **Mohab's real migrations** (from his handoff, not copied into this branch). Documents are uploaded and deleted exactly as his upload guide and `delete-document` flow do. | 43/43 (`results/prescriptions-draft-on-mohab-migrations-20261208.md`) |
| `check-mohab-guard.mjs <repo> <mohab-migrations-dir>` | applies his deletion migration after the draft so his guard validates the foreign key | accepted; a broken foreign key is rejected |

Mutation checks (rules removed on purpose, then restored):

| Rule removed | Failures |
|---|---|
| Medication: no revoke of UPDATE/DELETE | 2 |
| Medication: no version comparison | 6 |
| Prescription: version trigger not run on update | 12 |
| Prescription: no pending-deletion check | 5 |
| Prescription: `attachment_document_id` added to `tg_protect_columns` | 6 |

## Still to run on the Supabase TEST project (after review and approval)

1. Apply `20261208120000_medications_and_stock.sql` after Daniel's two migrations.
2. Re-run the same medication scenarios with real accounts (Daniel's `run-integration-tests.mjs` pattern: publishable key only, synthetic accounts).
3. Prescriptions: only after Mohab's `medical_documents` migration is applied. Rename the draft to `supabase/migrations/<timestamp after Mohab's>_prescriptions.sql`, then run the prescription scenarios **with Mohab's real deletion workflow** instead of the stand-in.
