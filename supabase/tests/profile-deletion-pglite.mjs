// Local check of profile deletion step 2 in PGlite (Postgres 17, in-process) with stubbed Supabase
// auth/storage schemas and roles. Touches no Supabase project. Synthetic users and files only.
// Applies Daniel's two profile migrations, Mohab's three medical-documents migrations and step 2.
//   npm install --no-save @electric-sql/pglite
//   node supabase/tests/profile-deletion-pglite.mjs <repo folder> <folder with Mohab's migrations>
// eslint-disable-next-line import/no-unresolved -- installed only when this check is run
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const mohab = process.argv[3];

const repo = process.argv[2];
const here = `${repo}/supabase/tests`;
const stubs = readFileSync(`${here}/profile-deletion-stubs.sql`, 'utf8');

const files = [
  `${repo}/supabase/migrations/20261202000000_profiles_and_sharing.sql`,
  `${repo}/supabase/migrations/20261202000100_shared_helpers_and_membership_rpcs.sql`,
  `${mohab}/20261202120500_medical_documents_and_storage.sql`,
  `${mohab}/20261203000100_medical_documents_secure_download.sql`,
  `${mohab}/20261206000100_medical_documents_deletion.sql`,
  `${here}/profile-deletion-module-stubs.sql`,
  `${repo}/supabase/migrations/20261208000100_profile_deletion_step2.sql`,
];
// a fresh database with every migration; extraSql runs just before step 2. Returns the error of the
// first migration that fails (null if all apply).
async function freshDatabase(extraSql = '') {
  const database = new PGlite();
  await database.exec(stubs);
  for (const f of files) {
    if (f.endsWith('20261208000100_profile_deletion_step2.sql') && extraSql) await database.exec(extraSql);
    try { await database.exec(`begin; ${readFileSync(f, 'utf8')}; commit;`); }
    catch (e) { await database.exec('rollback'); return { database, failed: `${f.split(/[\\/]/).pop()}: ${e.message}` }; }
  }
  return { database, failed: null };
}
const { database: db, failed } = await freshDatabase();
if (failed) { console.log('MIGRATION FAILED', failed); process.exit(1); }
console.log(`migrations applied: ${files.length}`);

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
{ const e = await err(() => upload(`${P.id}/hhhhhhhh0/new.pdf`)); ok('check 1: a new upload into a pending profile is refused (42501)', /not_allowed/.test(e ?? ''), e); }
{ const e = await err(() => upload(`${P.id}/aaaaaaaa1/report.pdf`)); ok('a retired name in a pending profile is refused', Boolean(e), e); }
{ const e = await err(() => q(`update storage.objects set name=$1 where name=$2`, [`${P.id}/movedxxx1/f.pdf`, `${other.id}/eeeeeeee5/keep.pdf`])); ok('check 1: moving an object into a pending profile folder is refused', /not_allowed/.test(e ?? ''), e); }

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
// an object that appears anyway (guard bypassed with triggers off: defence in depth for finish/resume)
await db.exec(`set session_replication_role = replica`);
await upload(`${P.id}/gggggggg7/late.pdf`);
await db.exec(`set session_replication_role = origin`);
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
await db.exec(`set session_replication_role = replica`); // stragglers that bypassed the guard (defence in depth)
for (let i = 0; i < 3; i++) await q(`insert into storage.objects (bucket_id, name, owner_id, metadata) values ('medical-documents', $1, $2, '{}')`, [`${M.id}/zzbatch0${i}/f.pdf`, A]); // simulated stragglers
await db.exec(`set session_replication_role = origin`);
// internal batch size via the owner (superuser) only
const b1 = (await q(`select public.retire_profile_storage($1, 2) r`, [M.id]))[0].r;
ok('batch of 2: two names and more=true', b1.object_names.length === 2 && b1.more === true, JSON.stringify(b1));
await q(`delete from storage.objects where name = any($1)`, [b1.object_names]); // the Edge Function removes the batch
const b2 = (await q(`select public.retire_profile_storage($1, 2) r`, [M.id]))[0].r;
ok('next batch: the last one, more=false', b2.object_names.length === 1 && b2.more === false, JSON.stringify(b2));
await q(`delete from storage.objects where name = any($1)`, [b2.object_names]);
ok('batched deletion finishes', (await finish(M.id)) === 'deleted');

// ================================================================ Mohab's review checks (8 Dec)
const ageObject = (name, interval) => q(`update storage.objects set created_at = now() - $2::interval where name = $1`, [name, interval]);
async function ageDocuments(profileId) {
  await q(`alter table public.medical_documents disable trigger user`);
  await q(`update public.medical_documents set updated_at = now() - interval '1 hour' where profile_id = $1`, [profileId]);
  await q(`alter table public.medical_documents enable trigger user`);
}
const removeAll = (profileId) => q(`delete from storage.objects where name like $1`, [`${profileId}/%`]);

// ---- check 1: uploads against a deleted profile, trigger order
{ const e = await err(() => upload(`${P.id}/afterdel1/f.pdf`)); ok('check 1: an upload into a deleted profile folder is refused', /not_allowed/.test(e ?? ''), e); }
{
  const order = (await q(`select tgname from pg_trigger where tgrelid = 'storage.objects'::regclass and not tgisinternal order by tgname`)).map((t) => t.tgname);
  ok('check 1: profile guard fires before the path check (profile -> path lock order)', order.indexOf('medical_document_a_profile_guard') < order.indexOf('medical_document_check_storage_path') && order.indexOf('medical_document_a_profile_guard') >= 0, order.join(', '));
}
{ const L = await makeProfile('Live'); await upload(`${L.id}/liveupl1/f.pdf`); ok('check 1: uploads into a live profile still work', true); }

// ---- check 2: recovery after an interrupted deletion (the app restarted, profile invisible)
const U = await makeProfile('Interrupted');
await q(`insert into public.profile_members (profile_id, user_id) values ($1, $2)`, [U.id, B]);
await addDoc(U.id, `${U.id}/uuuuuuuu1/u.pdf`);
const uConfirmed = await version(U.id);
await begin(A, U.id, uConfirmed); // the function stopped here (e.g. Storage failed, app closed)
ok('check 2: the profile is no longer in the creator\'s list', (await as(A, `select count(*) n from public.family_profiles where id = $1 and public.has_profile_access(id)`, [U.id]))[0].n === 0);
const unfinished = await as(A, `select * from public.list_my_unfinished_profile_deletions()`);
ok('check 2: the creator sees it as unfinished, with the confirmed version', unfinished.length === 1 && unfinished[0].profile_id === U.id && unfinished[0].expected_version === uConfirmed && unfinished[0].name === 'Interrupted', JSON.stringify(unfinished));
ok('check 2: a member does not see it', (await as(B, `select * from public.list_my_unfinished_profile_deletions()`)).length === 0);
ok('check 2: signed out sees nothing', (await as(null, `select * from public.list_my_unfinished_profile_deletions()`)).length === 0);
{ const e = await err(() => asRole('anon', `select * from public.list_my_unfinished_profile_deletions()`)); ok('check 2: anon cannot call the list', /permission denied/.test(e ?? ''), e); }
const uRetry = await begin(A, U.id, unfinished[0].expected_version);
ok('check 2: the listed version resumes the deletion', uRetry.resumed === true && uRetry.object_names.length === 1);
await removeAll(U.id);
ok('check 2: finish after the retry -> deleted', (await finish(U.id)) === 'deleted');
ok('check 2: nothing unfinished afterwards', (await as(A, `select * from public.list_my_unfinished_profile_deletions()`)).length === 0);

// ---- check 3: Mohab's operator workflow
// 3a. stalled document job on a profile pending deletion: it removes the object and deletes the row
const V = await makeProfile('Stalled docs');
const dv = await addDoc(V.id, `${V.id}/vvvvvvvv1/v.pdf`);
await upload(`${V.id}/vvvvvvvv2/.emptyFolderPlaceholder`, A, 0);
await begin(A, V.id, await version(V.id));
await ageDocuments(V.id);
const stalledDocs = await q(`select * from public.list_stalled_document_deletions()`);
ok('check 3: the pending profile\'s document is listed as a stalled document deletion', stalledDocs.some((d) => d.document_id === dv.id));
await q(`delete from storage.objects where name = $1`, [`${V.id}/vvvvvvvv1/v.pdf`]);
ok('check 3: finish_document_deletion works on a profile pending deletion', (await q(`select public.finish_document_deletion($1) r`, [dv.id]))[0].r === 'deleted');
ok('check 3: profile finish still refuses (folder marker left)', /storage_object_present/.test(await err(() => finish(V.id)) ?? ''));
const vResume = (await q(`select public.resume_profile_deletion($1) r`, [V.id]))[0].r;
ok('check 3: resume lists only the folder marker', JSON.stringify(vResume.object_names) === JSON.stringify([`${V.id}/vvvvvvvv2/.emptyFolderPlaceholder`]));
await removeAll(V.id);
ok('check 3: then the profile finishes', (await finish(V.id)) === 'deleted');

// 3b. orphan cleanup: skipped while pending, claimable when live, never reusable
const W = await makeProfile('Orphans');
const wOrphan = `${W.id}/wwwwwwww1/orphan.pdf`;
await upload(wOrphan);
await ageObject(wOrphan, '25 hours');
const listOrphans = async () => (await q(`select object_name from public.list_orphan_document_objects('24 hours')`)).map((o) => o.object_name);
ok('check 3: a live profile\'s old upload is an orphan candidate', (await listOrphans()).includes(wOrphan));
await begin(A, W.id, await version(W.id));
ok('check 3: not a candidate while the profile is pending deletion', !(await listOrphans()).includes(wOrphan));
ok('check 3: claim_orphan_document_object refuses it while pending', (await q(`select public.claim_orphan_document_object($1) r`, [wOrphan]))[0].r === false);
await removeAll(W.id);
ok('check 3: profile with an aged orphan finishes', (await finish(W.id)) === 'deleted');

const X = await makeProfile('Claimed first');
const xOrphan = `${X.id}/xxxxxxxx1/orphan.pdf`;
await upload(xOrphan);
await ageObject(xOrphan, '25 hours');
ok('check 3: operator claims the orphan first (live profile)', (await q(`select public.claim_orphan_document_object($1) r`, [xOrphan]))[0].r === true);
const xBegin = await begin(A, X.id, await version(X.id)); // the operator has not removed it yet
ok('check 3: profile deletion still lists the claimed object (already retired, no conflict)', xBegin.object_names.includes(xOrphan) && await retired(xOrphan));
await q(`delete from storage.objects where name = $1`, [xOrphan]); // removed by either side: same result
ok('check 3: finish after the operator removed it', (await finish(X.id)) === 'deleted');

// 3c. defence in depth (Mohab, 8 Dec): a late upload that still lands after the profile was deleted
// (simulated by bypassing the guard) stays unreadable and is removed by the orphan maintenance.
await q(`grant select, insert on storage.objects to authenticated`); // Supabase's default grants
const L = await makeProfile('Late upload');
await begin(A, L.id, await version(L.id));
ok('check 3c: the profile is deleted first', (await finish(L.id)) === 'deleted');
const late = `${L.id}/llllllll1/late.pdf`;
await db.exec(`set session_replication_role = replica`);
await upload(late);
await db.exec(`set session_replication_role = origin`);
await db.exec(`select set_config('request.jwt.claim.sub', '${A}', false)`);
ok('check 3c: the former creator cannot read the late file (no document row)',
  (await asRole('authenticated', `select count(*)::int n from storage.objects where name = $1`, [late]))[0].n === 0);
ok('check 3c: nor link it to a document (the profile is gone)', (await err(() => asRole('authenticated',
  `insert into public.medical_documents (profile_id, title, category, relevant_date, storage_path, original_file_name, mime_type)
   values ($1, 'Late', 'other', current_date, $2, 'late.pdf', 'application/pdf')`, [L.id, late]))) !== null);
ok('check 3c: not an orphan candidate before 24 hours', !(await listOrphans()).includes(late));
await ageObject(late, '25 hours');
ok('check 3c: after 24 hours it is an orphan candidate', (await listOrphans()).includes(late));
ok('check 3c: is_orphan_document_object agrees', (await q(`select public.is_orphan_document_object($1) r`, [late]))[0].r === true);
ok('check 3c: the operator can claim it (path retired)', (await q(`select public.claim_orphan_document_object($1) r`, [late]))[0].r === true && await retired(late));
await q(`delete from storage.objects where name = $1`, [late]); // the maintenance script removes it via the Storage API
ok('check 3c: after removal nothing is left in the deleted profile folder',
  (await q(`select count(*)::int n from storage.objects where name like $1`, [`${L.id}/%`]))[0].n === 0);
ok('check 3c: the claimed name cannot be uploaded again', (await err(() => upload(late))) !== null);

// ---- check 4: cascade into the other modules (stand-in tables, HANDOFF §7)
const R = await makeProfile('Cascade');
const dr = await addDoc(R.id, `${R.id}/rrrrrrrr1/r.pdf`);
await q(`insert into public.appointments (profile_id, title) values ($1, 'Check-up')`, [R.id]);
await q(`insert into public.health_measurements (profile_id, kind) values ($1, 'weight')`, [R.id]);
const [med] = await q(`insert into public.medications (profile_id, name) values ($1, 'Synthetic') returning id`, [R.id]);
await q(`insert into public.prescriptions (profile_id, medication_id, attachment_document_id) values ($1, $2, $3)`, [R.id, med.id, dr.id]);
const keepProfile = await makeProfile('Cascade neighbour');
await q(`insert into public.appointments (profile_id, title) values ($1, 'Keep')`, [keepProfile.id]);
await begin(A, R.id, await version(R.id));
await removeAll(R.id);
ok('check 4: profile with records in every module -> deleted', (await finish(R.id)) === 'deleted');
const leftovers = await q(`select
   (select count(*) from public.appointments where profile_id = $1) a,
   (select count(*) from public.health_measurements where profile_id = $1) m,
   (select count(*) from public.medications where profile_id = $1) md,
   (select count(*) from public.prescriptions where profile_id = $1) p,
   (select count(*) from public.medical_documents where profile_id = $1) d`, [R.id]);
ok('check 4: appointments, measurements, medications, prescriptions and documents all gone', Object.values(leftovers[0]).every((n) => n === 0), JSON.stringify(leftovers[0]));
ok('check 4: another profile\'s records untouched', (await q(`select count(*) n from public.appointments where profile_id = $1`, [keepProfile.id]))[0].n === 1);

// a document deleted on its own still only clears the prescription's attachment (Task 13 rule)
const S = await makeProfile('Attachment');
const ds = await addDoc(S.id, `${S.id}/ssssssss1/s.pdf`);
const [rx] = await q(`insert into public.prescriptions (profile_id, attachment_document_id) values ($1, $2) returning id, version`, [S.id, ds.id]);
await q(`select public.begin_document_deletion($1,$2,$3,$4)`, [A, ds.id, S.id, ds.version]);
await q(`delete from storage.objects where name = $1`, [`${S.id}/ssssssss1/s.pdf`]);
await q(`select public.finish_document_deletion($1)`, [ds.id]);
const rxAfter = (await q(`select profile_id, attachment_document_id, version from public.prescriptions where id = $1`, [rx.id]))[0];
ok('check 4: deleting one document clears only the attachment (profile kept, version + 1)', rxAfter.attachment_document_id === null && rxAfter.profile_id === S.id && rxAfter.version === rx.version + 1, JSON.stringify(rxAfter));

// a module table without ON DELETE CASCADE: step 2 refuses to install
{
  const bad = await freshDatabase(`create table public.bad_module (id uuid primary key default gen_random_uuid(), profile_id uuid not null references public.family_profiles (id));`);
  ok('check 4: step 2 refuses to apply when a foreign key to family_profiles is not cascade', /not ON DELETE CASCADE/.test(bad.failed ?? ''), bad.failed ?? 'applied');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
