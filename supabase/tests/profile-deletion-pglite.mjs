// Local check of profile deletion step 2 in PGlite (Postgres 17, in-process) with stubbed Supabase
// auth/storage schemas and roles. Touches no Supabase project. Synthetic users and files only.
// Applies Daniel's two profile migrations, Mohab's three medical-documents migrations and step 2.
//   npm install --no-save @electric-sql/pglite
//   node supabase/tests/profile-deletion-pglite.mjs <repo folder> <folder with Mohab's migrations>
// eslint-disable-next-line import/no-unresolved -- installed only when this check is run
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const repo = process.argv[2];
const mohab = process.argv[3];
const db = new PGlite();

const stubs = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema storage; create schema extensions;
create table auth.users (id uuid primary key, email text unique);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, storage, public to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (
  id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text,
  owner_id text, metadata jsonb, created_at timestamptz default now(), updated_at timestamptz default now(),
  unique (bucket_id, name));
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
create function storage.filename(name text) returns text language sql immutable as $$ select (string_to_array(name, '/'))[array_length(string_to_array(name, '/'), 1)] $$;
`;
await db.exec(stubs);

const files = [
  `${repo}/supabase/migrations/20261202000000_profiles_and_sharing.sql`,
  `${repo}/supabase/migrations/20261202000100_shared_helpers_and_membership_rpcs.sql`,
  `${mohab}/20261202120500_medical_documents_and_storage.sql`,
  `${mohab}/20261203000100_medical_documents_secure_download.sql`,
  `${mohab}/20261206000100_medical_documents_deletion.sql`,
  `${repo}/supabase/migrations/20261208000100_profile_deletion_step2.sql`,
];
for (const f of files) {
  try { await db.exec(`begin; ${readFileSync(f, 'utf8')}; commit;`); }
  catch (e) { await db.exec('rollback'); console.log('MIGRATION FAILED', f.split(/[\\/]/).pop(), e.message); process.exit(1); }
}
console.log('migrations applied: 6');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) pass++; else fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const q = async (sql, params) => (await db.query(sql, params)).rows;
const as = async (user, sql, params) => { await db.exec(`select set_config('request.jwt.claim.sub', '${user ?? ''}', false)`); return q(sql, params); };
const err = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };
const asRole = async (role, sql, params) => { await db.exec('begin'); await db.exec(`set local role ${role}`); try { const r = await q(sql, params); await db.exec('commit'); return r; } catch (e) { await db.exec('rollback'); throw e; } };

const A = '00000000-0000-4000-8000-00000000000a', B = '00000000-0000-4000-8000-00000000000b', C = '00000000-0000-4000-8000-00000000000c';
await q(`insert into auth.users values ($1,'a@example.com'),($2,'b@example.com'),($3,'c@example.com')`, [A, B, C]);

async function makeProfile(name) {
  const [p] = await as(A, `insert into public.family_profiles (name, date_of_birth) values ($1, date '1960-01-01') returning id, version`, [name]);
  return p;
}
async function upload(path, owner = A, size = 10) {
  await q(`insert into storage.objects (bucket_id, name, owner_id, metadata) values ('medical-documents', $1, $2, $3)`,
    [path, owner, JSON.stringify({ mimetype: 'application/pdf', size })]);
}
async function addDoc(profileId, path) {
  await upload(path);
  const [d] = await as(A, `insert into public.medical_documents (profile_id, title, category, relevant_date, storage_path, original_file_name, mime_type)
                           values ($1, 'Report', 'other', current_date, $2, 'r.pdf', 'application/pdf') returning id, version`, [profileId, path]);
  return d;
}
const version = async (id) => (await q(`select version from public.family_profiles where id = $1`, [id]))[0]?.version;
const begin = (actor, id, v) => q(`select public.begin_profile_deletion($1, $2, $3) as r`, [actor, id, v]).then((r) => r[0].r);
const finish = (id) => q(`select public.finish_profile_deletion($1) as r`, [id]).then((r) => r[0].r);
const retired = async (name) => (await q(`select exists (select 1 from public.medical_document_retired_paths where path_digest = sha256(convert_to($1,'UTF8'))) as x`, [name]))[0].x;

// ---- the column list of family_profiles may differ; find required columns
const cols = await q(`select column_name from information_schema.columns where table_schema='public' and table_name='family_profiles'`);
if (!cols.some((c) => c.column_name === 'name')) { console.log('family_profiles columns:', cols.map((c) => c.column_name).join(',')); process.exit(1); }

// ---------------------------------------------------------------- setup
const P = await makeProfile('Father');
await q(`insert into public.profile_members (profile_id, user_id) values ($1, $2)`, [P.id, B]);
await as(A, `select public.invite_by_email($1, 'c@example.com')`, [P.id]);
await addDoc(P.id, `${P.id}/aaaaaaaa1/report.pdf`);
await addDoc(P.id, `${P.id}/bbbbbbbb2/scan.pdf`);
await upload(`${P.id}/cccccccc3/.emptyFolderPlaceholder`, A, 0); // zero-byte folder marker
await upload(`${P.id}/dddddddd4/orphan.pdf`);                       // upload without a document row
const other = await makeProfile('Mother');
const dOther = await addDoc(other.id, `${other.id}/eeeeeeee5/keep.pdf`);
const v0 = await version(P.id);

// ---------------------------------------------------------------- privileges
for (const role of ['anon', 'authenticated']) {
  const e = await err(() => asRole(role, `select public.begin_profile_deletion($1,$2,$3)`, [A, P.id, v0]));
  ok(`${role} cannot call begin_profile_deletion`, /permission denied/.test(e ?? ''), e);
  const e2 = await err(() => asRole(role, `select public.finish_profile_deletion($1)`, [P.id]));
  ok(`${role} cannot call finish_profile_deletion`, /permission denied/.test(e2 ?? ''), e2);
}
for (const fn of ['public.profile_storage_work($1)', 'public.retire_profile_storage($1)']) {
  const e = await err(() => asRole('service_role', `select * from ${fn}`, [P.id]));
  ok(`service_role cannot call internal ${fn.split('(')[0]}`, /permission denied/.test(e ?? ''), e);
}
ok('authenticated cannot read retired paths', /permission denied/.test(await err(() => asRole('authenticated', `select * from public.medical_document_retired_paths`)) ?? ''));

// ---------------------------------------------------------------- refusals (nothing changes)
ok('no actor -> not_allowed', /not_allowed/.test(await err(() => begin(null, P.id, v0))));
ok('null version -> validation', /validation/.test(await err(() => begin(A, P.id, null))));
ok('null profile -> validation', /validation/.test(await err(() => begin(A, null, v0))));
ok('member -> not_allowed', /not_allowed/.test(await err(() => begin(B, P.id, v0))));
ok('pending invitee -> not_found', /not_found/.test(await err(() => begin(C, P.id, v0))));
ok('unknown profile -> not_found', /not_found/.test(await err(() => begin(A, '00000000-0000-4000-8000-000000000999', v0))));
{ const e = await err(() => begin(A, P.id, v0 + 5)); ok('other version -> stale_record', /stale_record/.test(e ?? ''), e + ' (v0=' + v0 + ')'); }
ok('finish on a live profile -> not_allowed', /not_allowed/.test(await err(() => finish(P.id))));
ok('resume on a live profile -> not_allowed', /not_allowed/.test(await err(() => q(`select public.resume_profile_deletion($1)`, [P.id]))));
ok('nothing changed by refusals', (await version(P.id)) === v0 && !(await q(`select deletion_pending from public.family_profiles where id=$1`, [P.id]))[0].deletion_pending);

// ---------------------------------------------------------------- begin
const r1 = await begin(A, P.id, v0);
const expected = [`${P.id}/aaaaaaaa1/report.pdf`, `${P.id}/bbbbbbbb2/scan.pdf`, `${P.id}/cccccccc3/.emptyFolderPlaceholder`, `${P.id}/dddddddd4/orphan.pdf`].sort();
ok('begin returns every object in the folder, sorted', JSON.stringify(r1.object_names) === JSON.stringify(expected), JSON.stringify(r1));
ok('begin: more=false, resumed=false', r1.more === false && r1.resumed === false);
ok('profile pending, version +1', (await version(P.id)) === v0 + 1 && (await q(`select deletion_pending from public.family_profiles where id=$1`, [P.id]))[0].deletion_pending);
ok('pending invitation cancelled', (await q(`select status from public.profile_invitations where profile_id=$1`, [P.id])).every((i) => i.status === 'cancelled'));
ok('documents marked pending', (await q(`select bool_and(deletion_pending) x from public.medical_documents where profile_id=$1`, [P.id]))[0].x === true);
ok('every name retired', (await Promise.all(expected.map(retired))).every(Boolean));
ok('other profile untouched', !(await retired(`${other.id}/eeeeeeee5/keep.pdf`)) && !(await q(`select deletion_pending from public.medical_documents where id=$1`, [dOther.id]))[0].deletion_pending);
ok('member no longer sees the profile', (await as(B, `select public.has_profile_access($1) x`, [P.id]))[0].x === false);
ok('member cannot add a document now', /not_found/.test(await err(() => as(A, `insert into public.medical_documents (profile_id, title, category, relevant_date, storage_path, original_file_name, mime_type) values ($1,'x','other',current_date,$2,'x.pdf','application/pdf')`, [P.id, `${P.id}/ffffffff6/x.pdf`])) ?? ''));
ok('a retired name cannot be uploaded again', /Choose a new upload name/.test(await err(() => upload(`${P.id}/dddddddd4/orphan2.pdf`).then(() => q(`update storage.objects set name=$1 where name=$2`, [`${P.id}/aaaaaaaa1/report.pdf`, `${P.id}/dddddddd4/orphan2.pdf`]))) ?? ''));
await q(`delete from storage.objects where name=$1`, [`${P.id}/dddddddd4/orphan2.pdf`]); // simulated late upload, removed again below

// ---------------------------------------------------------------- retry rules
ok('retry with the confirmed version (pending - 1) works', (await begin(A, P.id, v0)).resumed === true);
ok('retry with the pending version -> stale_record', /stale_record/.test(await err(() => begin(A, P.id, v0 + 1))));
ok('member retry -> not_found', /not_found/.test(await err(() => begin(B, P.id, v0))));
ok('version unchanged by retries', (await version(P.id)) === v0 + 1);

// ---------------------------------------------------------------- finish refuses while files exist
ok('finish refuses while objects exist', /storage_object_present/.test(await err(() => finish(P.id))));
ok('profile still there after refusal', (await version(P.id)) === v0 + 1);

// remove two objects, then a late upload under a new name appears (e.g. an upload that started before begin)
await q(`delete from storage.objects where name = any($1)`, [expected.slice(0, 2)]);
await upload(`${P.id}/gggggggg7/late.pdf`);
ok('finish still refuses (remaining + late upload)', /storage_object_present/.test(await err(() => finish(P.id))));
const r2 = await q(`select public.resume_profile_deletion($1) r`, [P.id]).then((r) => r[0].r);
ok('operator resume returns what is left, including the late upload', JSON.stringify(r2.object_names) === JSON.stringify([...expected.slice(2), `${P.id}/gggggggg7/late.pdf`].sort()), JSON.stringify(r2));
ok('late upload name now retired', await retired(`${P.id}/gggggggg7/late.pdf`));

// stalled list (needs an older updated_at)
await q(`alter table public.family_profiles disable trigger user`);
await q(`update public.family_profiles set updated_at = now() - interval '1 hour' where id=$1`, [P.id]);
await q(`alter table public.family_profiles enable trigger user`);
const stalled = await q(`select * from public.list_stalled_profile_deletions()`);
ok('stalled list shows the profile with its counts', stalled.length === 1 && stalled[0].profile_id === P.id && Number(stalled[0].document_count) === 2 && Number(stalled[0].objects_present) === 3, JSON.stringify(stalled));

// ---------------------------------------------------------------- finish
await q(`delete from storage.objects where name like $1`, [`${P.id}/%`]);
ok('finish -> deleted', (await finish(P.id)) === 'deleted');
ok('profile, members, invitations and documents gone', (await q(`select
   (select count(*) from public.family_profiles where id=$1) +
   (select count(*) from public.profile_members where profile_id=$1) +
   (select count(*) from public.profile_invitations where profile_id=$1) +
   (select count(*) from public.medical_documents where profile_id=$1) n`, [P.id]))[0].n === 0);
ok('retired names stay retired after deletion', (await Promise.all([...expected, `${P.id}/gggggggg7/late.pdf`].map(retired))).every(Boolean));
ok('finish again -> already_deleted', (await finish(P.id)) === 'already_deleted');
ok('begin on a deleted profile -> not_found', /not_found/.test(await err(() => begin(A, P.id, v0))));
ok('the other profile and its file are untouched', (await q(`select count(*) n from public.medical_documents where id=$1 and not deletion_pending`, [dOther.id]))[0].n === 1 && (await q(`select count(*) n from storage.objects where name=$1`, [`${other.id}/eeeeeeee5/keep.pdf`]))[0].n === 1);

// ---------------------------------------------------------------- a document already pending (document deletion interrupted)
const Q = await makeProfile('Child');
const dq = await addDoc(Q.id, `${Q.id}/hhhhhhhh8/x.pdf`);
await q(`select public.begin_document_deletion($1,$2,$3,$4)`, [A, dq.id, Q.id, dq.version]);
const dqVersion = (await q(`select version from public.medical_documents where id=$1`, [dq.id]))[0].version;
const r3 = await begin(A, Q.id, await version(Q.id));
ok('already-pending document: object still returned for removal', JSON.stringify(r3.object_names) === JSON.stringify([`${Q.id}/hhhhhhhh8/x.pdf`]));
ok('already-pending document: version not raised again', (await q(`select version from public.medical_documents where id=$1`, [dq.id]))[0].version === dqVersion);
await q(`delete from storage.objects where name=$1`, [`${Q.id}/hhhhhhhh8/x.pdf`]);
ok('finish after the document flow was interrupted -> deleted', (await finish(Q.id)) === 'deleted');

// ---------------------------------------------------------------- empty profile, and batching
const E = await makeProfile('Empty');
const rE = await begin(A, E.id, await version(E.id));
ok('empty profile: nothing to remove', rE.object_names.length === 0 && rE.more === false);
ok('empty profile: finish -> deleted', (await finish(E.id)) === 'deleted');

const M = await makeProfile('Many');
for (let i = 0; i < 5; i++) await upload(`${M.id}/batch000${i}/f.pdf`);
await begin(A, M.id, await version(M.id)); // default batch handles all 5
await q(`delete from storage.objects where name like $1`, [`${M.id}/%`]);
for (let i = 0; i < 3; i++) await q(`insert into storage.objects (bucket_id, name, owner_id, metadata) values ('medical-documents', $1, $2, '{}')`, [`${M.id}/zzbatch0${i}/f.pdf`, A]); // simulated stragglers
// internal batch size via the owner (superuser) only
const b1 = (await q(`select public.retire_profile_storage($1, 2) r`, [M.id]))[0].r;
ok('batch of 2: two names and more=true', b1.object_names.length === 2 && b1.more === true, JSON.stringify(b1));
await q(`delete from storage.objects where name = any($1)`, [b1.object_names]); // the Edge Function removes the batch
const b2 = (await q(`select public.retire_profile_storage($1, 2) r`, [M.id]))[0].r;
ok('next batch: the last one, more=false', b2.object_names.length === 1 && b2.more === false, JSON.stringify(b2));
await q(`delete from storage.objects where name = any($1)`, [b2.object_names]);
ok('batched deletion finishes', (await finish(M.id)) === 'deleted');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
