# MediFamily-test: deploy and live-test Mazen's migrations (run by Daniel)

Mohab approved the deployment (8 Dec 2026); Daniel reviewed the migrations. Branch `mazen/medications`, commit `5dca99c` or later.
Synthetic data only. **Stop at the first unexpected error or data change** and send the error text to Mazen.

## 1. Before (SQL Editor, read-only)
1. `select to_regclass('public.medications'), to_regclass('public.prescriptions');` → both `null`.
2. Run `supabase/tests/mazen/deploy-snapshot.sql` and save the result (CSV/copy) as **before**.

## 2. Apply (SQL Editor, one file per run, in this order)
1. `supabase/migrations/20261208120000_medications_and_stock.sql`
2. `supabase/migrations/20261208120100_prescriptions.sql`

Each file ends with your FK safety check. If a file fails, the editor rolls it back: stop, do not run the next file.

## 3. Verify (SQL Editor, read-only)
1. `supabase/tests/mazen/post-deploy-checks.sql` → all 12 rows `pass = true`.
2. `supabase/tests/mazen/deploy-snapshot.sql` again → identical to **before** (row counts, other modules' schema including the symptoms tables, functions, Storage object count).
3. Your hosted profile cascade check, now covering `medications`, `prescriptions`, `prescription_medicines`.

## 4. Live prescription/document checks (terminal, `.env.local` with the publishable key)
```
node supabase/tests/mazen/run-live-prescription-checks.mjs --run-synthetic jgmalxeukuiskwjeuepp
```
It creates synthetic accounts A–D, profiles P and Q, one medication and three synthetic PDFs, then runs I1 and I3–I8.
When it pauses, run the one printed `begin_document_deletion` statement in the SQL Editor (only this run's document Z),
then create the printed go-file; it runs I2 and writes `supabase/tests/mazen/results/live-prescriptions-<run>.md`.
I3–I6 together are Mohab's D17. Expected: 8 PASS, 0 FAIL.

## 5. Web check in Supabase mode (`npx expo start --web`, `.env.local` as above, a synthetic account)
- Medications: add one with two reminder times, edit it, reload the page, log out and in → still there.
- Stock: set 5 tablets with alert at 7 → "Refill needed"; reload → still there.
- Prescriptions: add one with a medicine linked to the medication and a synthetic PDF attachment; open the attachment; reload → still there.
- Sharing: a second synthetic account invited and accepted sees the same records; after revoking, it sees none.
- Set `EXPO_PUBLIC_DATA_SOURCE=supabase`. Keep both deletion flags unset (`EXPO_PUBLIC_DOCUMENT_DELETION`, `EXPO_PUBLIC_PROFILE_DELETION`).

## 6. Send back to Mazen
Pass/fail of §1–§5, the results file from §4, and any error text. No keys, tokens or e-mails.

## Recovery (only with Mohab's agreement)
`docs/mazen/deployment-recovery.md` §4 drops only Mazen's objects.
