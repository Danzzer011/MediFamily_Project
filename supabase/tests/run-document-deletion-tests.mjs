// Integration tests for secure document deletion (Task 13) on the Supabase TEST project.
// PREPARED, NOT RUN. Run only after review, once BOTH are in place on medifamily-test:
//   - migration supabase/migrations/20261206000100_medical_documents_deletion.sql applied
//   - Edge Function supabase/functions/delete-document deployed (same JWT setting as download-document)
//
//   node supabase/tests/run-document-deletion-tests.mjs --run-synthetic <Medifamily-test project ref>
//
// Publishable key only (from .env.local), synthetic accounts and files only; tokens, keys, paths and
// file names are never printed. Creates its own synthetic data and deletes only that data.
//
// Phase 1 (automatic): accounts A (creator of P and Q2), B (member of P), C (pending invitee of P),
//   D (outsider), E (member of P, revoked before the tests); documents in P and Q2; then D1-D9, D12-D16.
// Pause: prints two SQL statements for the SQL Editor (they simulate an interrupted deletion and a
//   deletion whose file is already gone, on the run's own synthetic rows) and waits for the go-file
//   supabase/tests/.document-deletion-go-<run>
// Phase 2: D10, D11 (retry paths) and the final checks. Results: supabase/tests/results/document-deletion-<run>.md
import { createClient } from '@supabase/supabase-js';
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, '..', '..');
const BUCKET = 'medical-documents';
const TEST_PROJECT_REF = 'jgmalxeukuiskwjeuepp';

function readEnvLocal() {
  const values = {};
  try {
    for (const line of readFileSync(join(projectRoot, '.env.local'), 'utf8').split(/\r?\n/)) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (match) values[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
  } catch {
    /* no .env.local */
  }
  return values;
}
const env = { ...readEnvLocal(), ...process.env };
const url = env.EXPO_PUBLIC_SUPABASE_URL;
const key = env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const [mode, confirmedRef, ...extraArgs] = process.argv.slice(2);
function isPublishableKey(value) {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value ?? '')) return true;
  try {
    return JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString('utf8')).role === 'anon';
  } catch {
    return false;
  }
}
if (mode !== '--run-synthetic' || confirmedRef !== TEST_PROJECT_REF || extraArgs.length ||
    url?.replace(/\/$/, '') !== `https://${confirmedRef}.supabase.co` || !isPublishableKey(key)) {
  console.error('Confirm the approved Medifamily-test project with --run-synthetic <project ref> and configure its URL and publishable key.');
  process.exit(2);
}
const fnUrl = (name) => `${url.replace(/\/$/, '')}/functions/v1/${name}`;
const runId = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '-' + randomBytes(2).toString('hex');
const GO_FILE = join(here, `.document-deletion-go-${runId}`);
const newClient = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const uploadId = () => randomBytes(9).toString('base64url').replace(/[^A-Za-z0-9_-]/g, 'x');
// a tiny synthetic PDF, different per document
const syntheticPdf = (label) => Buffer.from(`%PDF-1.4\n% synthetic MediFamily deletion test ${label} ${runId}\n%%EOF\n`);

async function makeUser(label) {
  const client = newClient();
  const email = `mf-del-${runId.toLowerCase()}-${label.toLowerCase()}@example.com`;
  const { data, error } = await client.auth.signUp({ email, password: randomBytes(18).toString('base64url') });
  if (error || !data.session) throw new Error(`register ${label}: ${error?.message ?? 'no session'}`);
  return { label, email, id: data.user.id, client, token: data.session.access_token };
}

const results = [];
async function test(id, who, action, expected, run) {
  try {
    const o = await run();
    results.push({ id, who, action, expected, status: o.status ?? (o.pass ? 'PASS' : 'FAIL'), actual: o.actual });
  } catch {
    results.push({ id, who, action, expected, status: 'FAIL', actual: 'Test could not complete.' });
  }
  const last = results[results.length - 1];
  console.log(`${last.status.padEnd(7)} ${id} ${who}: ${action}`);
}

async function addDocument(user, profileId, label) {
  const bytes = syntheticPdf(label);
  const path = `${profileId}/${uploadId()}/synthetic-${label}.pdf`;
  const up = await user.client.storage.from(BUCKET).upload(path, bytes, { contentType: 'application/pdf', upsert: false });
  if (up.error) throw new Error(`upload ${label}: ${up.error.message}`);
  const ins = await user.client
    .from('medical_documents')
    .insert({ profile_id: profileId, title: `Synthetic ${label}`, category: 'other', relevant_date: '2026-12-01', storage_path: path, original_file_name: `synthetic-${label}.pdf`, mime_type: 'application/pdf' })
    .select()
    .single();
  if (ins.error) throw new Error(`insert ${label}: ${ins.error.message}`);
  return { id: ins.data.id, version: ins.data.version, profileId, path, sha: sha(bytes) };
}

async function callDelete(token, body) {
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(fnUrl('delete-document'), { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, json };
}
const del = (user, doc, version = doc.version, profileId = doc.profileId) => callDelete(user?.token, { documentId: doc.id, profileId, expectedVersion: version });
async function download(user, doc) {
  const res = await fetch(fnUrl('download-document'), {
    method: 'POST',
    headers: { apikey: key, 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ documentId: doc.id }),
  });
  const body = Buffer.from(await res.arrayBuffer());
  return { status: res.status, sha: res.status === 200 ? sha(body) : null };
}
const visible = async (user, doc) => {
  const r = await user.client.from('medical_documents').select('id').eq('id', doc.id).maybeSingle();
  if (r.error) throw new Error('visibility check failed');
  return !!r.data;
};
const show = (r) => `HTTP ${r.status}${r.json?.deleted === true ? ' deleted' : ''}`;

async function main() {
  // preflight: the function must be deployed (a bad body must give 400/401, not 404 "function not found")
  const probe = await callDelete(null, {});
  if (probe.status !== 401) {
    console.error('The function did not return the expected unauthorized response. No fixtures were created.');
    process.exit(1);
  }

  // ---------------- Phase 1: setup
  const [A, B, C, D, E, F] = await Promise.all(['A', 'B', 'C', 'D', 'E', 'F'].map(makeUser));
  const mk = async (name) => (await A.client.from('family_profiles').insert({ name, date_of_birth: '1970-01-01', time_zone: 'Africa/Cairo' }).select().single()).data;
  const P = await mk(`Synthetic Deletion P ${runId}`);
  const Q2 = await mk(`Synthetic Deletion Q ${runId}`);
  for (const member of [B, E, F]) {
    const inv = await A.client.rpc('invite_by_email', { p_profile_id: P.id, p_email: member.email });
    if (inv.error) throw new Error(`invite: ${inv.error.message}`);
    const acc = await member.client.rpc('respond_to_invitation', { p_invitation_id: inv.data.id, p_expected_version: inv.data.version, p_accept: true });
    if (acc.error) throw new Error(`accept: ${acc.error.message}`);
  }
  const invC = await A.client.rpc('invite_by_email', { p_profile_id: P.id, p_email: C.email }); // stays pending
  if (invC.error) throw new Error(`invite C: ${invC.error.message}`);

  const docs = {};
  for (const label of ['creator', 'member', 'denied', 'stale', 'race', 'concurrent', 'keep', 'interrupted', 'missing']) docs[label] = await addDocument(A, P.id, label);
  docs.q = await addDocument(A, Q2.id, 'q');
  const rev = await A.client.rpc('revoke_member', { p_profile_id: P.id, p_user_id: E.id });
  if (rev.error) throw new Error(`revoke E: ${rev.error.message}`);
  const left = await F.client.rpc('leave_profile', { p_profile_id: P.id });
  if (left.error) throw new Error('leave F failed');

  // ---------------- Phase 1: tests
  await test('D1', 'A creator', 'delete own document with current version', '200 deleted; row gone; download 404', async () => {
    const r = await del(A, docs.creator);
    const gone = !(await visible(A, docs.creator)) && (await download(A, docs.creator)).status === 404;
    return { pass: r.status === 200 && r.json?.deleted === true && gone, actual: `${show(r)}; row/file gone: ${gone}` };
  });
  await test('D2', 'B member', 'delete a document of P', '200 deleted', async () => {
    const r = await del(B, docs.member);
    return { pass: r.status === 200 && !(await visible(A, docs.member)), actual: show(r) };
  });
  for (const [id, who, user] of [
    ['D3', 'C pending invitee', C],
    ['D4', 'D outsider', D],
    ['D5', 'E revoked member', E],
    ['D20', 'F former member', F],
  ]) {
    await test(id, who, 'delete a document of P', '404 not_found; document unchanged and downloadable by A', async () => {
      const r = await del(user, docs.denied);
      const dl = await download(A, docs.denied);
      return { pass: r.status === 404 && (await visible(A, docs.denied)) && dl.sha === docs.denied.sha, actual: `${show(r)}; A download ${dl.status}` };
    });
  }
  await test('D6', 'A creator', 'cross-profile: Q2 document sent with profile P', '404; Q2 document unchanged', async () => {
    const r = await del(A, docs.q, docs.q.version, P.id);
    return { pass: r.status === 404 && (await visible(A, docs.q)), actual: show(r) };
  });
  await test('D7', 'A creator', 'stale version (document edited after loading)', '409 stale_record; nothing hidden', async () => {
    const upd = await A.client.rpc('update_document_details', { p_document_id: docs.stale.id, p_expected_version: 1, p_title: 'Synthetic stale (edited)', p_category: 'other', p_relevant_date: '2026-12-02' });
    if (upd.error) throw new Error(`edit: ${upd.error.message}`);
    const r = await del(A, docs.stale, 1);
    const dl = await download(A, docs.stale);
    return { pass: r.status === 409 && dl.status === 200, actual: `${show(r)}; still downloadable ${dl.status}` };
  });
  await test('D8', 'A + B', 'two simultaneous deletions with the same version', 'each 200 (or 404 if it arrived after the other finished); deleted once; no 5xx', async () => {
    const [r1, r2] = await Promise.all([del(A, docs.concurrent), del(B, docs.concurrent)]);
    const statuses = [r1.status, r2.status].sort();
    const ok = statuses.includes(200) && statuses.every((s) => s === 200 || s === 404) && !(await visible(A, docs.concurrent));
    return { pass: ok, actual: `${show(r1)} / ${show(r2)}` };
  });
  await test('D9', 'A + B', 'deletion racing a details edit (same loaded version)', 'exactly one wins; delete can report stale_record or edit can report not_found', async () => {
    const [r, e] = await Promise.all([
      del(A, docs.race, 1),
      B.client.rpc('update_document_details', { p_document_id: docs.race.id, p_expected_version: 1, p_title: 'Synthetic race edit', p_category: 'other', p_relevant_date: '2026-12-03' }),
    ]);
    const deleteWon = r.status === 200 && e.error?.message === 'not_found';
    const editWon = r.status === 409 && !e.error;
    return { pass: deleteWon !== editWon, actual: `delete ${show(r)}; edit ${e.error ? 'rejected' : 'ok'}` };
  });
  await test('D12', 'A creator', 'unrelated document of the same profile after all deletions', 'still listed and byte-identical', async () => {
    const dl = await download(A, docs.keep);
    return { pass: dl.status === 200 && dl.sha === docs.keep.sha, actual: `download ${dl.status}, sha match ${dl.sha === docs.keep.sha}` };
  });
  await test('D13', 'B member', 'direct REST DELETE / PATCH on medical_documents and direct Storage remove', 'refused; document and file intact', async () => {
    const d1 = await B.client.from('medical_documents').delete().eq('id', docs.keep.id).select();
    const d2 = await B.client.from('medical_documents').update({ title: 'x' }).eq('id', docs.keep.id).select();
    const d3 = await B.client.storage.from(BUCKET).remove([docs.keep.path]);
    const dl = await download(A, docs.keep);
    const refused = (d1.error || (d1.data ?? []).length === 0) && (d2.error || (d2.data ?? []).length === 0) && (d3.error || (d3.data ?? []).length === 0);
    return { pass: refused && dl.sha === docs.keep.sha, actual: `delete ${d1.error?.code ?? (d1.data ?? []).length}, update ${d2.error?.code ?? (d2.data ?? []).length}, storage ${d3.error ? 'error' : (d3.data ?? []).length}; file ${dl.status}` };
  });
  await test('D14', 'A creator', 'call begin/finish/list RPCs directly with a user session', 'permission denied for every function', async () => {
    const calls = await Promise.all([
      A.client.rpc('begin_document_deletion', { p_actor_id: A.id, p_document_id: docs.keep.id, p_profile_id: P.id, p_expected_version: 1 }),
      A.client.rpc('finish_document_deletion', { p_document_id: docs.keep.id }),
      A.client.rpc('list_orphan_document_objects', {}),
      A.client.rpc('list_stalled_document_deletions', {}),
      A.client.rpc('is_orphan_document_object', { p_object_name: docs.keep.path }),
      A.client.rpc('claim_orphan_document_object', { p_object_name: docs.keep.path }),
    ]);
    const denied = calls.every((c) => c.error && (c.error.code === '42501' || /permission denied/i.test(c.error.message)));
    return { pass: denied && (await visible(A, docs.keep)), actual: calls.map((c) => c.error?.code ?? 'allowed').join(', ') };
  });
  await test('D15', 'no session', 'call delete-document without a token / with a bad body', '401 auth / 400 validation', async () => {
    const r1 = await callDelete(null, { documentId: docs.keep.id, profileId: P.id, expectedVersion: 1 });
    const r2 = await callDelete(A.token, { documentId: 'x', storagePath: docs.keep.path });
    return { pass: r1.status === 401 && r2.status === 400 && (await visible(A, docs.keep)), actual: `${show(r1)} / ${show(r2)}` };
  });
  await test('D16', 'A creator', 'a fresh upload without a row (orphan in progress)', 'not deletable by clients; left for the >= 24 h dry-run cleanup', async () => {
    const path = `${P.id}/${uploadId()}/synthetic-orphan.pdf`;
    const up = await A.client.storage.from(BUCKET).upload(path, syntheticPdf('orphan'), { contentType: 'application/pdf', upsert: false });
    const rm = await A.client.storage.from(BUCKET).remove([path]);
    return { pass: !up.error && (rm.error || (rm.data ?? []).length === 0), actual: `upload ${up.error ? 'failed' : 'ok'}; client remove ${rm.error ? 'error' : (rm.data ?? []).length}` };
  });
  await test('D17', 'A creator', 'prescription link cleared + version bumped, prescription kept', 'needs Mazen\'s prescriptions migration', async () => {
    const probeRx = await A.client.from('prescriptions').select('id').limit(1);
    if (probeRx.error) return { status: 'BLOCKED', actual: `prescriptions table not available (${probeRx.error.code ?? 'error'})` };
    return { status: 'BLOCKED', actual: 'table exists: extend this test with save_prescription once its contract is final' };
  });
  await test('D19', 'A creator', 'reuse an object name after deleting its document', 'upload refused', async () => {
    const upload = await A.client.storage.from(BUCKET).upload(docs.creator.path, syntheticPdf('reuse'), {
      contentType: 'application/pdf', upsert: false,
    });
    return { pass: !!upload.error, actual: upload.error ? 'upload refused' : 'upload accepted' };
  });

  // ---------------- Pause: operator simulates interruptions (synthetic rows of this run only)
  console.log('\nRun these two statements in the SQL Editor of medifamily-test (they only touch this run\'s synthetic rows):\n');
  console.log(`  select public.begin_document_deletion('${A.id}', '${docs.interrupted.id}', '${P.id}', ${docs.interrupted.version});`);
  console.log(`  select public.begin_document_deletion('${A.id}', '${docs.missing.id}', '${P.id}', ${docs.missing.version});`);
  console.log(`\nThen delete ONLY the second document's file in Storage (bucket ${BUCKET}, folder ${P.id}/, file synthetic-missing.pdf),`);
  console.log(`and create the file ${GO_FILE} to continue.\n`);
  const deadline = Date.now() + 15 * 60_000;
  while (!existsSync(GO_FILE) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 3000));
  if (existsSync(GO_FILE)) {
    rmSync(GO_FILE);
  } else {
    results.push({ id: 'D18', who: 'Operator', action: 'Prepare interruption fixtures', expected: 'Run-specific confirmation', status: 'FAIL', actual: 'Operator confirmation timed out.' });
  }

  // ---------------- Phase 2
  if (!results.some((result) => result.id === 'D18')) {
  for (const [id, who, user] of [
    ['D21', 'C pending invitee', C],
    ['D22', 'E revoked member', E],
    ['D23', 'F former member', F],
  ]) {
    await test(id, who, 'resume deletion with the original confirmed version', '404 not_found', async () => {
      const response = await del(user, docs.interrupted);
      return { pass: response.status === 404 && response.json?.error === 'not_found', actual: show(response) };
    });
  }
  await test('D10', 'A creator', 'interrupted deletion (pending, file present)', 'hidden + download 404; wrong version 409; same version resumes to 200', async () => {
    const hidden = !(await visible(A, docs.interrupted));
    const dl = await download(A, docs.interrupted);
    const wrong = await del(A, docs.interrupted, docs.interrupted.version + 1);
    const outsider = await del(D, docs.interrupted);
    const retry = await del(B, docs.interrupted); // any user with access, original version
    return {
      pass: hidden && dl.status === 404 && wrong.status === 409 && outsider.status === 404 && retry.status === 200,
      actual: `hidden ${hidden}; download ${dl.status}; wrong version ${show(wrong)}; outsider ${show(outsider)}; retry ${show(retry)}`,
    };
  });
  await test('D11', 'A creator', 'interrupted deletion whose file is already gone', '200 deleted (missing object counts as removed)', async () => {
    const r = await del(A, docs.missing);
    return { pass: r.status === 200 && r.json?.deleted === true, actual: show(r) };
  });
  await test('D12b', 'A creator', 'unrelated document after the retries', 'still byte-identical', async () => {
    const dl = await download(A, docs.keep);
    return { pass: dl.sha === docs.keep.sha, actual: `download ${dl.status}` };
  });
  }

  // ---------------- report
  const dir = join(here, 'results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `document-deletion-${runId}.md`);
  const lines = [
    `# Document deletion integration run ${runId}`,
    '',
    'Synthetic accounts and files only; publishable key only. Paths, tokens and emails are not recorded.',
    '',
    '| # | Who | Action | Expected | Result | Actual |',
    '|---|---|---|---|---|---|',
    ...results.map((r) => `| ${r.id} | ${r.who} | ${r.action} | ${r.expected} | ${r.status} | ${r.actual} |`),
    '',
    `Totals: ${['PASS', 'FAIL', 'BLOCKED'].map((s) => `${s} ${results.filter((r) => r.status === s).length}`).join(', ')}`,
  ];
  writeFileSync(file, lines.join('\n'));
  console.log(`\nResults: ${file}`);
  process.exit(results.some((r) => r.status === 'FAIL') ? 1 : 0);
}

main().catch(() => {
  console.error('Synthetic verification stopped. Fixtures from this run may remain in the test project.');
  process.exit(1);
});
