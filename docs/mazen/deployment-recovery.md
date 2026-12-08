# Deployment and recovery: medications and prescriptions (MediFamily-test)

Deploy only after Daniel's review and **Mohab's explicit approval**. Synthetic data only. Stop at the first unexpected error.

## 1. Before
1. Confirm the deployed order already present: Daniel `20261202000000`, `20261202000100`, `20261208000100`; Mohab `20261202120500`, `20261203000100`, `20261206000100`.
2. Confirm the new tables do not exist yet: `select to_regclass('public.medications'), to_regclass('public.prescriptions');` → both `null`.
3. Record baseline counts (read-only) for unchanged-data comparison:
   `select (select count(*) from family_profiles), (select count(*) from medical_documents), (select count(*) from profile_members);`

## 2. Apply (SQL Editor, one file per run; each file runs as one transaction in the editor)
1. `supabase/migrations/20261208120000_medications_and_stock.sql`
2. `supabase/migrations/20261208120100_prescriptions.sql`

If a file fails, the editor rolls that file back. Stop, keep the error text, and do not apply the next file.

## 3. Verify
- `supabase/tests/mazen/post-deploy-checks.sql`: every row `pass = true` (12 checks; validated locally on the full schema).
- The baseline counts from §1.3 are unchanged.

## 4. Recovery (only with Mohab's agreement; removes only Mazen's objects, which hold synthetic data only)
Run in one transaction, newest objects first:
```sql
begin;
drop function if exists public.link_prescription_medicine(uuid, uuid, integer, uuid, uuid);
drop function if exists public.delete_prescription(uuid, uuid, integer);
drop function if exists public.save_prescription(uuid, uuid, integer, text, text, date, uuid, jsonb);
drop function if exists public.prescription_check_links(uuid, uuid, jsonb);
drop function if exists public.prescription_check_input(text, text, date, jsonb);
drop table if exists public.prescription_medicines;
drop table if exists public.prescriptions;
drop function if exists public.prescription_medicines_link_cleared();
drop function if exists public.delete_medication(uuid, uuid, integer);
drop function if exists public.update_medication_stock(uuid, uuid, integer, numeric, text, numeric);
drop function if exists public.update_medication(uuid, uuid, integer, text, text, time[], date, date);
drop function if exists public.lock_medication_for_change(uuid, uuid, integer);
drop function if exists public.medication_check_stock(numeric, text, numeric);
drop function if exists public.medication_check_schedule(text, text, time[], date, date);
drop table if exists public.medications;
drop function if exists public.medications_normalise();
drop function if exists public.medication_reminder_times_ok(time[]);
commit;
```
- **Not touched:** Daniel's and Mohab's tables, functions, triggers and Storage. Dropping `prescriptions` removes only the foreign key that points at `medical_documents`, not the documents themselves.
- **Note:** Mohab's deletion migration validates the prescription foreign key only when it runs; it does not need to run again.
