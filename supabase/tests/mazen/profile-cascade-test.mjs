// Profile deletion cascade on the full local schema: Daniel x2, Mohab x3 (real), medications,
// prescriptions draft. Deletes one profile row (as the server would at the last step of profile
// deletion) and checks that all its medication/prescription/document rows are gone, no error is
// raised by the triggers, and another profile is untouched. Local emulation, not Supabase.
import { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const [repo, mohab] = process.argv.slice(2);
const db = new PGlite();
await db.exec(readFileSync(join(process.argv[1], '..', 'stubs.sql'), 'utf8'));
for (const f of ['20261202000000_profiles_and_sharing.sql', '20261202000100_shared_helpers_and_membership_rpcs.sql'])
  await db.exec(readFileSync(join(repo, 'supabase/migrations', f), 'utf8'));
for (const f of readdirSync(mohab).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(join(mohab, f), 'utf8'));
await db.exec(readFileSync(join(repo, 'supabase/migrations/20261208120000_medications_and_stock.sql'), 'utf8'));
await db.exec(readFileSync(join(repo, 'supabase/drafts/prescriptions.draft.sql'), 'utf8'));

const A = randomUUID();
await db.query('insert into auth.users values ($1, $2)', [A, 'a@example.test']);
async function as(sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [A]);
    await tx.exec('set local role authenticated');
    return (await tx.query(sql, params)).rows;
  });
}
async function seed(name) {
  const [{ id: p }] = await as(`insert into public.family_profiles (name, date_of_birth, time_zone) values ($1, '1960-01-01', 'UTC') returning id`, [name]);
  const [{ id: m }] = await as(`insert into public.medications (profile_id, name, dosage_instructions, reminder_times, treatment_start, remaining_quantity, stock_unit, refill_threshold) values ($1, 'Synthetic Med', '1 tablet', '{08:00,20:00}', '2026-11-01', 10, 'tablets', 5) returning id`, [p]);
  const path = `${p}/${randomUUID().replace(/-/g, '')}/scan.pdf`;
  await as(`insert into storage.objects (bucket_id, name, owner, owner_id, metadata) values ('medical-documents', $1, auth.uid(), auth.uid()::text, jsonb_build_object('mimetype', 'application/pdf', 'size', 100))`, [path]);
  const [{ id: d }] = await as(`insert into public.medical_documents (profile_id, title, category, relevant_date, storage_path, original_file_name, mime_type) values ($1, 'Scan', 'prescription', '2026-12-01', $2, 'scan.pdf', 'application/pdf') returning id`, [p, path]);
  const [rx] = await as(`select * from public.save_prescription($1, null, null, 'Dr. Synthetic', 'GP', '2026-11-20', $2, $3::jsonb)`,
    [p, d, JSON.stringify([{ medicine_name: 'Synthetic Med', dosage_instructions: 'Twice daily', medication_id: m }, { medicine_name: 'Cream', medication_id: null }])]);
  return { p, m, d, rx: rx.id };
}
const counts = async (p) => (await db.query(`select
  (select count(*) from public.medications where profile_id = $1)::int as medications,
  (select count(*) from public.prescriptions where profile_id = $1)::int as prescriptions,
  (select count(*) from public.prescription_medicines where profile_id = $1)::int as medicines,
  (select count(*) from public.medical_documents where profile_id = $1)::int as documents`, [p])).rows[0];

const P = await seed('Profile to delete');
const Q = await seed('Profile to keep');
const qBefore = await counts(Q.p);
const qRx = (await db.query('select version, attachment_document_id from public.prescriptions where id = $1', [Q.rx])).rows[0];
console.log('before  P:', JSON.stringify(await counts(P.p)), ' Q:', JSON.stringify(qBefore));
let error = null;
try { await db.query('delete from public.family_profiles where id = $1', [P.p]); } catch (e) { error = e.message; }
console.log('delete profile P ->', error ?? 'ok');
const pAfter = await counts(P.p);
const qAfter = await counts(Q.p);
const qRxAfter = (await db.query('select version, attachment_document_id from public.prescriptions where id = $1', [Q.rx])).rows[0];
console.log('after   P:', JSON.stringify(pAfter), ' Q:', JSON.stringify(qAfter));
const ok = !error && Object.values(pAfter).every((n) => n === 0) && JSON.stringify(qAfter) === JSON.stringify(qBefore)
  && qRxAfter.version === qRx.version && qRxAfter.attachment_document_id === qRx.attachment_document_id;
console.log(ok ? 'PASS: P fully removed, Q unchanged (rows, prescription version and attachment)' : 'FAIL');
process.exit(ok ? 0 : 1);
