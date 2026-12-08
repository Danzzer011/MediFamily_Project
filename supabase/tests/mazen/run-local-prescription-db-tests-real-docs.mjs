// LOCAL emulation (PGlite, PostgreSQL 17) of the DRAFT prescriptions schema on top of MOHAB'S REAL
// medical_documents migrations (Mazen_Handoff.zip, 8 Dec 2026), NOT Supabase. Only Supabase internals
// are stand-ins: auth.uid(), roles anon/authenticated/service_role, storage.buckets/objects and
// storage.foldername()/filename(). Documents are created as in SYNTHETIC_DOCUMENT_UPLOAD_GUIDE.md and
// deleted as the delete-document Edge Function does: begin_document_deletion -> remove the storage
// object -> finish_document_deletion, as service_role.
//   node run-local-prescription-db-tests-real-docs.mjs <repo> <results.md> <mohab-migrations-dir>
import { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const repo = process.argv[2];
const db = new PGlite();
await db.exec(`
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key, email text unique);
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  grant usage on schema public to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
`);
for (const file of [
  'supabase/migrations/20261202000000_profiles_and_sharing.sql',
  'supabase/migrations/20261202000100_shared_helpers_and_membership_rpcs.sql',
]) await db.exec(readFileSync(join(repo, file), 'utf8'));

// ---- Supabase storage stand-ins + service_role ----
await db.exec(`
  create role service_role nologin bypassrls;
  grant usage on schema public to service_role;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[], owner uuid, created_at timestamptz default now(), updated_at timestamptz default now());
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets (id), name text, owner uuid, owner_id text,
    created_at timestamptz default now(), updated_at timestamptz default now(), last_accessed_at timestamptz default now(), metadata jsonb, version text, user_metadata jsonb,
    unique (bucket_id, name));
  create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:greatest(array_length(string_to_array(name, '/'), 1) - 1, 0)] $$;
  create function storage.filename(name text) returns text language sql immutable as $$ select (string_to_array(name, '/'))[array_length(string_to_array(name, '/'), 1)] $$;
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated, service_role;
  grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
  grant select on storage.buckets to anon, authenticated, service_role;
  grant execute on function storage.foldername(text), storage.filename(text) to anon, authenticated, service_role;
`);
const mohabDir = process.argv[4];
for (const file of readdirSync(mohabDir).filter((f) => f.endsWith('.sql')).sort()) {
  await db.exec(readFileSync(join(mohabDir, file), 'utf8'));
  console.log('applied Mohab ' + file);
}
await db.exec(readFileSync(join(repo, 'supabase/migrations/20261208000100_profile_deletion_step2.sql'), 'utf8'));
console.log('applied Daniel 20261208000100_profile_deletion_step2.sql');
await db.exec(readFileSync(join(repo, 'supabase/migrations/20261208120000_medications_and_stock.sql'), 'utf8'));
await db.exec(readFileSync(join(repo, 'supabase/migrations/20261208120100_prescriptions.sql'), 'utf8'));
console.log('applied Daniel x2, Mohab x3 (real), medications, prescriptions draft');

const users = {};
for (const label of ['A', 'B', 'C', 'D']) {
  users[label] = { id: randomUUID(), email: `${label.toLowerCase()}@example.test` };
  await db.query('insert into auth.users values ($1, $2)', [users[label].id, users[label].email]);
}
async function as(label, sql, params = []) {
  const who = label === 'anon' ? '' : users[label].id;
  try {
    return await db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who]);
      await tx.exec(`set local role ${label === 'anon' ? 'anon' : 'authenticated'}`);
      return { ok: true, rows: (await tx.query(sql, params)).rows };
    });
  } catch (e) {
    return { ok: false, code: e.code, message: e.message };
  }
}
// superuser = the server side of Mohab's (stand-in) deletion workflow
const admin = (sql, params = []) => db.query(sql, params);
function codeOf(r) {
  if (r.ok) return 'ok';
  if (['stale_record', 'not_allowed', 'not_found'].includes(r.message)) return r.message;
  if (r.message.startsWith('validation:')) return 'validation';
  if (r.code === '42501') return 'denied';
  if (r.code === '23503') return 'fk_violation';
  return `error ${r.code} ${r.message}`;
}
const results = [];
function record(id, who, action, expected, actual) {
  const pass = String(actual) === String(expected);
  results.push({ id, who, action, expected, actual, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  #${id} ${who}: ${action} -> ${actual}${pass ? '' : ` (expected ${expected})`}`);
}

const save = `select * from public.save_prescription($1, $2, $3, $4, $5, $6::date, $7, $8::jsonb)`;
const read = async (id) => (await admin(`select * from public.prescriptions where id = $1`, [id])).rows[0];
const medicines = async (id) => (await admin(`select medicine_name, dosage_instructions, medication_id, position from public.prescription_medicines where prescription_id = $1 order by position`, [id])).rows;

// ---- setup: A creator of P (B accepted member, C pending invitee), D creator of Q ----
const P = (await as('A', `insert into public.family_profiles (name, date_of_birth, time_zone) values ('Synthetic Parent', '1960-01-01', 'UTC') returning id`)).rows[0].id;
const Q = (await as('D', `insert into public.family_profiles (name, date_of_birth, time_zone) values ('Other family', '1970-01-01', 'UTC') returning id`)).rows[0].id;
for (const l of ['B', 'C']) await as('A', `select public.invite_by_email($1, $2)`, [P, users[l].email]);
const invB = (await as('B', `select id, version from public.profile_invitations where recipient_user_id = auth.uid()`)).rows[0];
await as('B', `select public.respond_to_invitation($1, $2, true)`, [invB.id, invB.version]);
const insMed = `insert into public.medications (profile_id, name, dosage_instructions, reminder_times, treatment_start) values ($1, $2, '1 tablet', '{08:00}', '2026-11-01') returning id`;
const medP = (await as('A', insMed, [P, 'Synthetic Med P'])).rows[0].id;
const medQ = (await as('D', insMed, [Q, 'Synthetic Med Q'])).rows[0].id;
async function asService(sql, params = []) {
  try {
    return await db.transaction(async (tx) => {
      await tx.exec('set local role service_role');
      return { ok: true, rows: (await tx.query(sql, params)).rows };
    });
  } catch (e) { return { ok: false, code: e.code, message: e.message }; }
}
// upload (storage.objects, as the user) then the metadata row, as in the upload guide
async function createDoc(label, profileId, title) {
  const path = `${profileId}/${randomUUID().replace(/-/g, '')}/scan.pdf`;
  const up = await as(label, `insert into storage.objects (bucket_id, name, owner, owner_id, metadata)
    values ('medical-documents', $1, auth.uid(), auth.uid()::text, jsonb_build_object('mimetype', 'application/pdf', 'size', 100))`, [path]);
  if (!up.ok) throw new Error(`upload as ${label}: ${up.message}`);
  const doc = await as(label, `insert into public.medical_documents (profile_id, title, category, relevant_date, storage_path, original_file_name, mime_type)
    values ($1, $2, 'prescription', '2026-12-01', $3, 'scan.pdf', 'application/pdf') returning id`, [profileId, title, path]);
  if (!doc.ok) throw new Error(`document row as ${label}: ${doc.message}`);
  return doc.rows[0].id;
}
// delete-document Edge Function, step 1: mark pending (service role, actor = the user)
async function beginDeletion(label, documentId, profileId) {
  const v = (await admin('select version from public.medical_documents where id = $1', [documentId])).rows[0].version;
  const r = await asService('select public.begin_document_deletion($1, $2, $3, $4) as res', [users[label].id, documentId, profileId, v]);
  if (!r.ok) throw new Error('begin_document_deletion: ' + r.message);
  return r.rows[0].res;
}
// steps 2 + 3: Storage removes the object, then the row is finished (deleted)
async function finishDeletion(documentId) {
  const path = (await admin('select storage_path from public.medical_documents where id = $1', [documentId])).rows[0].storage_path;
  await admin("delete from storage.objects where bucket_id = 'medical-documents' and name = $1", [path]);
  const r = await asService('select public.finish_document_deletion($1) as res', [documentId]);
  if (!r.ok) throw new Error('finish_document_deletion: ' + r.message);
  return r.rows[0].res;
}
const docP = await createDoc('A', P, 'Prescription scan');
const docP2 = await createDoc('A', P, 'Second scan');
const docQ = await createDoc('D', Q, 'Other family scan');
const items = (medId) => JSON.stringify([
  { medicine_name: 'Synthetic Med P', dosage_instructions: 'Twice daily', medication_id: medId },
  { medicine_name: 'Synthetic Cream', dosage_instructions: null, medication_id: null },
]);

// ---- create / edit / versions ----
let r = await as('A', save, [P, null, null, 'Dr. Synthetic', 'General practice', '2026-11-20', docP, items(medP)]);
const rx = r.rows?.[0];
record(1, 'A creator', 'create prescription with 2 medicines, a schedule link and an attachment', 'ok', codeOf(r));
record(2, 'database', 'new prescription starts at version 1', 1, rx?.version);
record(3, 'database', 'medicine rows saved in order', 'Synthetic Med P,Synthetic Cream', (await medicines(rx.id)).map((m) => m.medicine_name).join(','));
r = await as('B', save, [P, rx.id, 1, 'Dr. Synthetic', 'Cardiology', '2026-11-20', docP, items(medP)]);
record(4, 'B member', 'edit with current version 1', 'ok', codeOf(r));
record(5, 'database', 'edit raises version by exactly 1', 2, (await read(rx.id)).version);
r = await as('A', save, [P, rx.id, 1, 'Dr. Stale', 'Cardiology', '2026-11-20', docP, items(medP)]);
record(6, 'A creator', 'edit with old version 1', 'stale_record', codeOf(r));
record(7, 'database', 'stale edit did not overwrite', 'Dr. Synthetic', (await read(rx.id)).doctor_name);

// ---- attachment can be changed and removed through the version-checked function ----
// (attachment_document_id must NOT be in tg_protect_columns, or these edits would be silently undone)
const docSwap = await createDoc('A', P, 'Replacement scan');
r = await as('A', save, [P, rx.id, 2, 'Dr. Synthetic', 'Cardiology', '2026-11-20', docSwap, items(medP)]);
record('8a', 'A creator', 'replace the attachment through save_prescription', 'ok', codeOf(r));
record('8b', 'database', 'new attachment stored, version 3', `${docSwap}/3`, `${(await read(rx.id)).attachment_document_id}/${(await read(rx.id)).version}`);
r = await as('A', save, [P, rx.id, 3, 'Dr. Synthetic', 'Cardiology', '2026-11-20', null, items(medP)]);
record('8c', 'A creator', 'remove the attachment through save_prescription', 'ok', codeOf(r));
record('8d', 'database', 'link removed (document itself kept), version 4', 'null/4/1',
  `${(await read(rx.id)).attachment_document_id}/${(await read(rx.id)).version}/${(await admin('select count(*)::int as n from public.medical_documents where id = $1', [docSwap])).rows[0].n}`);
r = await as('A', save, [P, rx.id, 4, 'Dr. Synthetic', 'Cardiology', '2026-11-20', docP, items(medP)]);
record('8e', 'A creator', 'attach the original document again', 'ok', codeOf(r));
const v5 = (await read(rx.id)).version;

// ---- Mohab's check 1: composite FK, same profile only ----
r = await admin(`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'prescriptions_attachment_same_profile'`);
record(8, 'schema', 'check 1: composite FK (attachment_document_id, profile_id) -> medical_documents(id, profile_id)', 'true',
  /FOREIGN KEY \(attachment_document_id, profile_id\) REFERENCES medical_documents\(id, profile_id\)/.test(r.rows[0]?.def ?? ''));
r = await as('A', save, [P, rx.id, v5, 'Dr. Synthetic', 'Cardiology', '2026-11-20', docQ, items(medP)]);
record(9, 'A creator', 'check 1: attach another profile\'s document (through the function)', 'validation', codeOf(r));
r = await admin(`update public.prescriptions set attachment_document_id = $1 where id = $2`, [docQ, rx.id]).then(() => ({ ok: true }), (e) => ({ ok: false, code: e.code, message: e.message }));
record(10, 'database (superuser)', 'check 1: even a direct write cannot link another profile\'s document', 'fk_violation', codeOf(r));

// ---- Mohab's check 2: ON DELETE SET NULL (attachment_document_id) only ----
r = await admin(`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'prescriptions_attachment_same_profile'`);
record(11, 'schema', 'check 2: ON DELETE SET NULL (attachment_document_id) only', 'true', /ON DELETE SET NULL \(attachment_document_id\)/.test(r.rows[0]?.def ?? ''));

// ---- Mohab's check 4: pending-deletion document cannot be attached ----
await beginDeletion('A', docP2, P); // Edge Function step 1 only: pending
r = await as('A', save, [P, rx.id, v5, 'Dr. Synthetic', 'Cardiology', '2026-11-20', docP2, items(medP)]);
record(12, 'A creator', 'check 4: attach a document pending deletion', 'validation', codeOf(r));
record(13, 'database', 'check 4: rejected save changed nothing (same version, old attachment kept)', 'true',
  String((await read(rx.id)).version === v5 && (await read(rx.id)).attachment_document_id === docP));

// ---- Mohab's checks 3 + 5: delete the linked document ----
const before = await read(rx.id);
const medsBefore = await medicines(rx.id);
await beginDeletion('A', docP, P); // Edge Function step 1
r = await as('A', `select attachment_document_id from public.prescriptions where id = $1`, [rx.id]);
record(14, 'A creator', 'while the document is pending deletion, the prescription is still readable', '1', r.rows?.length);
record('15a', 'Edge Function flow', 'finish_document_deletion after the object is removed', 'deleted', await finishDeletion(docP));
const after = await read(rx.id);
record(15, 'database', 'check 2: link cleared, profile_id kept', 'true', String(after.attachment_document_id === null && after.profile_id === P));
record(16, 'database', 'check 3: version increased by exactly 1 when the document was deleted', before.version + 1, after.version);
record(17, 'database', 'check 5: doctor, speciality and visit date unchanged', 'true',
  String(after.doctor_name === before.doctor_name && after.speciality === before.speciality && String(after.visit_date) === String(before.visit_date)));
record(18, 'database', 'check 5: medicine rows unchanged (names, instructions, links, order)', 'true', String(JSON.stringify(await medicines(rx.id)) === JSON.stringify(medsBefore)));
r = await admin(`select count(*)::int as n from public.medications where id = $1`, [medP]);
record(19, 'database', 'check 5: linked medication schedule still exists', 1, r.rows[0].n);
r = await as('B', save, [P, rx.id, before.version, 'Dr. Synthetic', 'Cardiology', '2026-11-20', docP, items(medP)]);
record(20, 'B member', 'a form opened before the document deletion cannot restore the link', 'stale_record', codeOf(r));

// ---- medication deletion keeps the written medicine ----
const v0 = (await read(rx.id)).version;
r = await as('A', `select public.delete_medication($1, $2, 1)`, [P, medP]);
record(21, 'A creator', 'delete the linked medication', 'ok', codeOf(r));
const medsAfterMedDelete = await medicines(rx.id);
record(22, 'database', 'written medicine kept, only its link cleared', 'Synthetic Med P|Twice daily|null',
  `${medsAfterMedDelete[0].medicine_name}|${medsAfterMedDelete[0].dosage_instructions}|${medsAfterMedDelete[0].medication_id}`);
record(23, 'database', 'prescription version raised once when the link was cleared', v0 + 1, (await read(rx.id)).version);

// ---- link_prescription_medicine ----
const medP2 = (await as('A', insMed, [P, 'Synthetic Med P2'])).rows[0].id;
const medicineId = (await admin(`select id from public.prescription_medicines where prescription_id = $1 and position = 0`, [rx.id])).rows[0].id;
const v1 = (await read(rx.id)).version;
r = await as('B', `select * from public.link_prescription_medicine($1, $2, $3, $4, $5)`, [P, rx.id, v1, medicineId, medP2]);
record(24, 'B member', 'link a written medicine to a schedule', 'ok', codeOf(r));
record(25, 'database', 'linking raises the version by exactly 1', v1 + 1, (await read(rx.id)).version);
r = await as('A', `select * from public.link_prescription_medicine($1, $2, $3, $4, $5)`, [P, rx.id, v1 + 1, medicineId, medQ]);
record(26, 'A creator', 'link to another profile\'s medication', 'validation', codeOf(r));

// ---- access and direct writes ----
r = await as('C', `select count(*)::int as n from public.prescriptions`);
record(27, 'C pending invitee', 'reads prescriptions', 0, r.rows?.[0].n);
r = await as('D', `select count(*)::int as n from public.prescriptions where profile_id = $1`, [P]);
record(28, 'D outsider', 'reads P\'s prescriptions', 0, r.rows?.[0].n);
r = await as('D', save, [P, null, null, 'Dr. X', 'GP', '2026-11-20', null, items(null)]);
record(29, 'D outsider', 'create a prescription in P', 'not_found', codeOf(r));
r = await as('A', `insert into public.prescriptions (profile_id, doctor_name, speciality, visit_date) values ($1, 'Direct', 'GP', '2026-11-20')`, [P]);
record(30, 'A creator', 'direct INSERT into prescriptions', 'denied', codeOf(r));
r = await as('A', `update public.prescriptions set doctor_name = 'Direct' where id = $1`, [rx.id]);
record(31, 'A creator', 'direct UPDATE of prescriptions', 'denied', codeOf(r));
r = await as('A', `delete from public.prescription_medicines where prescription_id = $1`, [rx.id]);
record(32, 'A creator', 'direct DELETE of prescription medicines', 'denied', codeOf(r));

// ---- atomic save: a bad medicine leaves nothing behind ----
const countBefore = (await admin(`select count(*)::int as n from public.prescriptions`)).rows[0].n;
r = await as('A', save, [P, null, null, 'Dr. Partial', 'GP', '2026-11-20', null, JSON.stringify([{ medicine_name: 'OK' }, { medicine_name: 'Bad link', medication_id: medQ }])]);
record(33, 'A creator', 'create with one valid and one cross-profile medicine', 'validation', codeOf(r));
record(34, 'database', 'nothing half-saved', countBefore, (await admin(`select count(*)::int as n from public.prescriptions`)).rows[0].n);

// ---- delete prescription keeps schedules and documents ----
const docP3 = await createDoc('A', P, 'Third scan');
const vNow = (await read(rx.id)).version;
r = await as('A', save, [P, rx.id, vNow, 'Dr. Synthetic', 'Cardiology', '2026-11-20', docP3, items(medP2)]);
r = await as('A', `select public.delete_prescription($1, $2, $3)`, [P, rx.id, vNow]);
record(35, 'A creator', 'delete with an old version', 'stale_record', codeOf(r));
r = await as('A', `select public.delete_prescription($1, $2, $3)`, [P, rx.id, vNow + 1]);
record(36, 'A creator', 'delete with the current version', 'ok', codeOf(r));
r = await admin(`select (select count(*) from public.prescription_medicines where prescription_id = $1)::int as rows,
  (select count(*) from public.medications where id = $2)::int as meds, (select count(*) from public.medical_documents where id = $3)::int as docs`, [rx.id, medP2, docP3]);
record(37, 'database', 'medicine rows removed; linked schedule and document kept', '0/1/1', `${r.rows[0].rows}/${r.rows[0].meds}/${r.rows[0].docs}`);

const passed = results.filter((x) => x.pass).length;
console.log(`\n${passed}/${results.length} passed`);
writeFileSync(process.argv[3] ?? 'prescription-results.md', [
  '# Local database checks: prescriptions DRAFT on Mohab\'s REAL document migrations (PGlite emulation, NOT Supabase)',
  '',
  `Run: ${new Date().toISOString()} - ${(await db.query('select version()')).rows[0].version.split(',')[0]}`,
  'Applied in deployment order: Daniel 20261202000000 + 20261202000100, Mohab 20261202120500 + 20261203000100 + 20261206000100 (real files from Mazen_Handoff.zip), medications, supabase/migrations/20261208120100_prescriptions.sql.',
  'Documents: uploaded to storage.objects as the user, then inserted (upload guide). Deletion: begin_document_deletion -> object removed -> finish_document_deletion as service_role (delete-document flow). Stand-ins only for auth.uid(), roles and Supabase storage tables/functions.',
  '',
  '| # | Who | Action | Expected | Actual | Result |',
  '|---|---|---|---|---|---|',
  ...results.map((x) => `| ${x.id} | ${x.who} | ${x.action} | ${x.expected} | ${String(x.actual).replace(/\|/g, '/')} | ${x.pass ? 'PASS' : 'FAIL'} |`),
  '',
  `**${passed}/${results.length} passed.**`,
].join('\n'));
process.exit(passed === results.length ? 0 : 1);
