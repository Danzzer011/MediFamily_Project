// Race check for profile deletion step 2 (Mohab's check 1) on a real local PostgreSQL 17 with two
// connections. Touches no Supabase project; synthetic data only; the database is temporary.
// Same stubbed auth/storage schemas as profile-deletion-pglite.mjs.
//   npm install --no-save embedded-postgres@17.12.0-beta.19 pg
//   node supabase/tests/profile-deletion-race.mjs <repo folder> <folder with Mohab's migrations> <empty temp folder>
// eslint-disable-next-line import/no-unresolved -- installed only when this check is run
import EmbeddedPostgres from 'embedded-postgres';
// eslint-disable-next-line import/no-unresolved -- installed only when this check is run
import pg from 'pg';
import { readFileSync } from 'node:fs';

const [repo, mohab, dataDir] = process.argv.slice(2);
const port = 54329;
const server = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'local-only', port, persistent: false });
await server.initialise();
await server.start();

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) pass++;
  else fail++;
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};
const connect = async () => {
  const c = new pg.Client({ host: 'localhost', port, user: 'postgres', password: 'local-only', database: 'postgres' });
  await c.connect();
  return c;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// resolves to 'blocked' if the promise has not settled after ms
const settledWithin = (promise, ms) => Promise.race([promise.then(() => 'done', () => 'done'), sleep(ms).then(() => 'blocked')]);
const errorOf = (promise) => promise.then(() => null, (e) => e.message);

try {
  const admin = await connect();
  await admin.query(readFileSync(`${repo}/supabase/tests/profile-deletion-stubs.sql`, 'utf8'));
  for (const f of [
    `${repo}/supabase/migrations/20261202000000_profiles_and_sharing.sql`,
    `${repo}/supabase/migrations/20261202000100_shared_helpers_and_membership_rpcs.sql`,
    `${mohab}/20261202120500_medical_documents_and_storage.sql`,
    `${mohab}/20261203000100_medical_documents_secure_download.sql`,
    `${mohab}/20261206000100_medical_documents_deletion.sql`,
    `${repo}/supabase/tests/profile-deletion-module-stubs.sql`,
    `${repo}/supabase/migrations/20261208000100_profile_deletion_step2.sql`,
  ]) {
    await admin.query(`begin; ${readFileSync(f, 'utf8')}; commit;`);
  }
  console.log('migrations applied on PostgreSQL', (await admin.query('show server_version')).rows[0].server_version);

  const A = '00000000-0000-4000-8000-00000000000a';
  await admin.query(`insert into auth.users values ($1, 'a@example.com')`, [A]);
  await admin.query(`select set_config('request.jwt.claim.sub', $1, false)`, [A]);
  const makeProfile = async (name) =>
    (await admin.query(`insert into public.family_profiles (name, date_of_birth) values ($1, date '1960-01-01') returning id, version`, [name])).rows[0];
  const uploadSql = `insert into storage.objects (bucket_id, name, owner_id, metadata) values ('medical-documents', $1, $2, '{"mimetype":"application/pdf","size":10}')`;
  const objectCount = async (prefix) => Number((await admin.query(`select count(*) n from storage.objects where name like $1`, [`${prefix}/%`])).rows[0].n);

  const uploader = await connect();
  const deleter = await connect();

  // 1. an upload in progress, then the deletion starts: begin waits, then lists the new object
  {
    const P = await makeProfile('Race 1');
    await uploader.query('begin');
    await uploader.query(uploadSql, [`${P.id}/inflight1/f.pdf`, A]);
    const beginning = deleter.query(`select public.begin_profile_deletion($1, $2, $3) r`, [A, P.id, P.version]);
    ok('race 1: begin waits for the upload in progress', (await settledWithin(beginning, 1500)) === 'blocked');
    await uploader.query('commit');
    const r = (await beginning).rows[0].r;
    ok('race 1: after the upload commits, begin lists the new object for removal', r.object_names.includes(`${P.id}/inflight1/f.pdf`), JSON.stringify(r.object_names));
  }

  // 2. finish in progress, then an upload arrives: it waits, then is refused (no orphan)
  {
    const P = await makeProfile('Race 2');
    await admin.query(`select public.begin_profile_deletion($1, $2, $3)`, [A, P.id, P.version]);
    await deleter.query('begin');
    await deleter.query(`select public.finish_profile_deletion($1)`, [P.id]);
    const uploading = uploader.query(uploadSql, [`${P.id}/latecome/f.pdf`, A]);
    ok('race 2: the upload waits for finish', (await settledWithin(uploading, 1500)) === 'blocked');
    await deleter.query('commit');
    const e = await errorOf(uploading);
    ok('race 2: after finish commits, the upload is refused', /not_allowed/.test(e ?? ''), e);
    ok('race 2: no object left in the deleted profile folder', (await objectCount(P.id)) === 0);
  }

  // 3. an upload whose transaction started (and read the profile as live) before finish committed
  {
    const P = await makeProfile('Race 3');
    await admin.query(`select public.begin_profile_deletion($1, $2, $3)`, [A, P.id, P.version]);
    await admin.query(`alter table public.family_profiles disable trigger user`);
    await admin.query(`update public.family_profiles set deletion_pending = false where id = $1`, [P.id]); // live again, for the race
    await admin.query(`alter table public.family_profiles enable trigger user`);
    await uploader.query('begin');
    await uploader.query(`select public.has_profile_access($1)`, [P.id]); // the policy's check, no lock
    await admin.query(`update public.family_profiles set deletion_pending = true where id = $1`, [P.id]);
    await admin.query(`select public.finish_profile_deletion($1)`, [P.id]);
    const e = await errorOf(uploader.query(uploadSql, [`${P.id}/stale0001/f.pdf`, A]));
    await uploader.query('rollback');
    ok('race 3: an upload checked before finish is refused after it', /not_allowed/.test(e ?? ''), e);
    ok('race 3: no object left', (await objectCount(P.id)) === 0);
  }

  // 4. without the guard (what Mohab asked about): the same race leaves an orphan
  {
    await admin.query(`alter table storage.objects disable trigger medical_document_a_profile_guard`);
    const P = await makeProfile('Race 4 without guard');
    await admin.query(`select public.begin_profile_deletion($1, $2, $3)`, [A, P.id, P.version]);
    await deleter.query('begin');
    await deleter.query(`select public.finish_profile_deletion($1)`, [P.id]);
    const uploading = uploader.query(uploadSql, [`${P.id}/noguard1/f.pdf`, A]);
    await deleter.query('commit');
    await errorOf(uploading);
    ok('without the guard the race leaves an orphan (shows why the guard is needed)', (await objectCount(P.id)) === 1);
    await admin.query(`alter table storage.objects enable trigger medical_document_a_profile_guard`);
  }

  // 5. no deadlock between an upload (profile -> path) and a deletion (profile -> documents -> path)
  {
    const P = await makeProfile('Race 5');
    await uploader.query('begin');
    await uploader.query(uploadSql, [`${P.id}/lockord1/f.pdf`, A]);
    const beginning = deleter.query(`select public.begin_profile_deletion($1, $2, $3) r`, [A, P.id, P.version]);
    await sleep(300);
    await uploader.query(uploadSql, [`${P.id}/lockord2/f.pdf`, A]); // second path lock while begin waits
    await uploader.query('commit');
    const e = await errorOf(beginning);
    ok('race 5: no deadlock, begin completes after the uploads', e === null, e);
  }

  await uploader.end();
  await deleter.end();
  await admin.end();
} catch (e) {
  fail++;
  console.log('ERROR', e.message);
} finally {
  await server.stop();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
