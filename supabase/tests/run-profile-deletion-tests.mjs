// Live tests for profile deletion step 2 on the Supabase TEST project.
// PREPARED, NOT RUN. Run only together with Mohab, once all of these are on medifamily-test:
//   - Mohab's Task 13 migration 20261206000100_medical_documents_deletion.sql
//   - supabase/migrations/20261208000100_profile_deletion_step2.sql
//   - Edge Function supabase/functions/delete-profile (same JWT setting as delete-document)
//
//   node supabase/tests/run-profile-deletion-tests.mjs --run-synthetic <test project ref>
//
// Publishable key only (from .env.local). Synthetic accounts (random passwords, never printed or
// stored) and synthetic files only; it changes only the data it creates. Tokens, keys, ids, paths and
// the project address are never printed or written to the results file.
//
// Accounts: A (creator of P and Q), B (accepted member of P), D (outsider).
// P has 2 documents and 1 upload without a document row; Q has no files.
// Not covered here (manual, see the results file): a Storage outage (503) and its retry.
// Results: supabase/tests/results/profile-deletion-live-<run>.md
import { createClient } from '@supabase/supabase-js';
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, '..', '..');
const BUCKET = 'medical-documents';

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
const url = (env.EXPO_PUBLIC_SUPABASE_URL ?? '').replace(/\/$/, '');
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
// the project ref is typed by the person running it and must match .env.local; it is not stored here
if (mode !== '--run-synthetic' || !/^[a-z0-9]{20}$/.test(confirmedRef ?? '') || extraArgs.length ||
    url !== `https://${confirmedRef}.supabase.co` || !isPublishableKey(key)) {
  console.error('Confirm the approved test project with --run-synthetic <project ref>, and configure its URL and publishable key in .env.local.');
  process.exit(2);
}

const runId = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '-' + randomBytes(2).toString('hex');
const newClient = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const uploadId = () => randomBytes(9).toString('base64url').replace(/[^A-Za-z0-9_-]/g, 'x');
const syntheticPdf = (label) => Buffer.from(`%PDF-1.4\n% synthetic MediFamily profile deletion test ${label} ${runId}\n%%EOF\n`);

async function makeUser(label) {
  const client = newClient();
  const email = `mf-pdel-${runId.toLowerCase()}-${label.toLowerCase()}@example.com`;
  const { data, error } = await client.auth.signUp({ email, password: randomBytes(18).toString('base64url') });
  if (error || !data.session) throw new Error(`register ${label} failed`);
  return { label, email, id: data.user.id, client, token: data.session.access_token };
}

async function callDelete(token, body) {
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${url}/functions/v1/delete-profile`, { method: 'POST', headers, body: JSON.stringify(body) });
  let json = null;
  try {
    json = await response.json();
  } catch {
    /* no body */
  }
  return { status: response.status, body: json };
}

async function createProfile(user, name) {
  const { data, error } = await user.client
    .from('family_profiles')
    .insert({ name, date_of_birth: '1960-01-01' })
    .select('id, version')
    .single();
  if (error) throw new Error('create profile failed');
  return data;
}

async function addDocument(user, profileId, label, withRow = true) {
  const path = `${profileId}/${uploadId()}/${label}.pdf`;
  const up = await user.client.storage.from(BUCKET).upload(path, syntheticPdf(label), { contentType: 'application/pdf', upsert: false });
  if (up.error) throw new Error('upload failed');
  if (withRow) {
    const { error } = await user.client.from('medical_documents').insert({
      profile_id: profileId,
      title: `Synthetic ${label}`,
      category: 'other',
      relevant_date: '2026-12-01',
      storage_path: path,
      original_file_name: `${label}.pdf`,
      mime_type: 'application/pdf',
    });
    if (error) throw new Error('document insert failed');
  }
  return path;
}

const results = [];
async function test(id, who, action, expected, run) {
  try {
    const outcome = await run();
    results.push({ id, who, action, expected, status: outcome.pass ? 'PASS' : 'FAIL', actual: outcome.actual });
  } catch {
    results.push({ id, who, action, expected, status: 'FAIL', actual: 'Test could not complete.' });
  }
}
const statusIs = (r, status, code) => ({
  pass: r.status === status && (code === undefined || r.body?.error === code),
  actual: `${r.status}${r.body?.error ? ` ${r.body.error}` : r.body?.deleted ? ' deleted' : ''}`,
});

// ---------------------------------------------------------------- setup
const A = await makeUser('A');
const B = await makeUser('B');
const D = await makeUser('D');
const P = await createProfile(A, `Synthetic P ${runId}`);
const Q = await createProfile(A, `Synthetic Q ${runId}`);
{
  const inv = await A.client.rpc('invite_by_email', { p_profile_id: P.id, p_email: B.email });
  if (inv.error) throw new Error('invite failed');
  const acc = await B.client.rpc('respond_to_invitation', { p_invitation_id: inv.data.id, p_expected_version: inv.data.version, p_accept: true });
  if (acc.error) throw new Error('accept failed');
}
const paths = [await addDocument(A, P.id, 'one'), await addDocument(A, P.id, 'two'), await addDocument(A, P.id, 'orphan', false)];
const pVersion = (await A.client.from('family_profiles').select('version').eq('id', P.id).single()).data.version;

// ---------------------------------------------------------------- refusals (nothing changes)
await test('L1', 'none', 'no token', '401 auth', async () => statusIs(await callDelete(null, { profileId: P.id, expectedVersion: pVersion }), 401));
await test('L2', 'A', 'bad body (no version)', '400 validation', async () => statusIs(await callDelete(A.token, { profileId: P.id }), 400, 'validation'));
await test('L3', 'B (member)', 'delete P', '403 not_allowed', async () => statusIs(await callDelete(B.token, { profileId: P.id, expectedVersion: pVersion }), 403, 'not_allowed'));
await test('L4', 'D (outsider)', 'delete P', '404 not_found', async () => statusIs(await callDelete(D.token, { profileId: P.id, expectedVersion: pVersion }), 404, 'not_found'));
await test('L5', 'A', 'delete P with another version', '409 stale_record', async () => statusIs(await callDelete(A.token, { profileId: P.id, expectedVersion: pVersion + 5 }), 409, 'stale_record'));
await test('L6', 'A, B', 'P still visible after the refusals', 'both see P', async () => {
  const a = await A.client.from('family_profiles').select('id').eq('id', P.id);
  const b = await B.client.from('family_profiles').select('id').eq('id', P.id);
  return { pass: a.data?.length === 1 && b.data?.length === 1, actual: `A ${a.data?.length ?? 'error'}, B ${b.data?.length ?? 'error'}` };
});

// ---------------------------------------------------------------- deletion
await test('L7', 'A (creator)', 'delete P (2 documents + 1 upload without a row)', '200 deleted', async () => statusIs(await callDelete(A.token, { profileId: P.id, expectedVersion: pVersion }), 200));
await test('L8', 'A, B', 'P, its documents and B\'s membership are gone', 'nothing visible', async () => {
  const a = await A.client.from('family_profiles').select('id').eq('id', P.id);
  const b = await B.client.from('family_profiles').select('id').eq('id', P.id);
  const docs = await A.client.from('medical_documents').select('id').eq('profile_id', P.id);
  const members = await B.client.from('profile_members').select('profile_id').eq('profile_id', P.id);
  const n = [a, b, docs, members].map((r) => r.data?.length ?? -1);
  return { pass: n.every((x) => x === 0), actual: n.join('/') };
});
await test('L9', 'A', 'upload again to a deleted file name', 'refused', async () => {
  const up = await A.client.storage.from(BUCKET).upload(paths[0], syntheticPdf('again'), { contentType: 'application/pdf', upsert: false });
  return { pass: Boolean(up.error), actual: up.error ? 'refused' : 'ACCEPTED' };
});
await test('L10', 'A', 'upload a new name into the deleted profile folder', 'refused', async () => {
  const up = await A.client.storage.from(BUCKET).upload(`${P.id}/${uploadId()}/new.pdf`, syntheticPdf('new'), { contentType: 'application/pdf', upsert: false });
  return { pass: Boolean(up.error), actual: up.error ? 'refused' : 'ACCEPTED' };
});
await test('L11', 'A', 'the same request again', '404 not_found (already deleted)', async () => statusIs(await callDelete(A.token, { profileId: P.id, expectedVersion: pVersion }), 404, 'not_found'));
await test('L12', 'A', 'delete Q (no files)', '200 deleted', async () => statusIs(await callDelete(A.token, { profileId: Q.id, expectedVersion: Q.version }), 200));

// ---------------------------------------------------------------- report (no ids, paths, keys or host)
const passed = results.filter((r) => r.status === 'PASS').length;
const lines = [
  `# Profile deletion step 2 – live results (run ${runId})`,
  '',
  'Test project, synthetic accounts and files only. Manual check still needed: Storage outage -> 503, then the same request -> 200.',
  '',
  '| # | Who | Action | Expected | Actual | Result |',
  '|---|---|---|---|---|---|',
  ...results.map((r) => `| ${r.id} | ${r.who} | ${r.action} | ${r.expected} | ${r.actual} | ${r.status} |`),
  '',
  `${passed}/${results.length} passed.`,
  '',
];
const outDir = join(here, 'results');
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `profile-deletion-live-${runId}.md`), lines.join('\n'));
console.log(`${passed}/${results.length} passed (results in supabase/tests/results).`);
process.exit(passed === results.length ? 0 : 1);
