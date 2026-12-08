// Security tests for the download-document Edge Function and the follow-up migration
// 20261203000100_medical_documents_secure_download.sql, on the Supabase TEST project.
//
//   node supabase/tests/run-secure-download-tests.mjs
//
// Two phases in ONE run, so responses cached before the change can be told apart from fresh requests:
//   Phase 1 (BEFORE the change: the direct-read policy still exists, the function is not deployed yet):
//     creates synthetic accounts (A creator, B member, C pending invitee, D outsider), profiles P and Q,
//     uploads files and downloads one of them DIRECTLY twice as B, to warm the CDN cache for B's token.
//   Pause: prints what the operator must do, then waits for the file supabase/tests/.secure-download-go:
//     1. apply 20261203000100_medical_documents_secure_download.sql
//     2. deploy the download-document Edge Function
//     3. mark the printed "pending document" as pending deletion (SQL Editor, synthetic row only)
//     4. create the go-file
//   Phase 2 (AFTER the change): all checks below. Results go to supabase/tests/results/secure-download-<run>.md
//
// Publishable key only (from .env.local); synthetic data only; tokens and keys are never printed or saved.
// Outcomes: PASS, FAIL, BLOCKED, N/A, and WINDOW = a response served from a cache filled BEFORE the change
// (a documented remaining window, not a fresh authorisation failure).
import { createClient } from '@supabase/supabase-js';
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, '..', '..');
const BUCKET = 'medical-documents';
const MAX_BYTES = 10485760;
const GO_FILE = join(here, '.secure-download-go');

function readEnvLocal() {
  const values = {};
  let text = '';
  try {
    text = readFileSync(join(projectRoot, '.env.local'), 'utf8');
  } catch {
    return values;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (match) values[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
  return values;
}
const env = { ...readEnvLocal(), ...process.env };
const url = env.EXPO_PUBLIC_SUPABASE_URL;
const key = env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (!url || !key || url.includes('your-project-ref')) {
  console.error('Add EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY to .env.local first.');
  process.exit(1);
}
const FUNCTION_URL = `${url}/functions/v1/download-document`;
const runId = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '-' + randomBytes(2).toString('hex');

const newClient = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
async function makeUser(label) {
  const client = newClient();
  const email = `mf-sec-${runId.toLowerCase()}-${label.toLowerCase()}@example.com`;
  const { data, error } = await client.auth.signUp({ email, password: randomBytes(18).toString('base64url') });
  if (error || !data.session) throw new Error(`Could not register test user ${label}: ${error?.message ?? 'no session (turn off "Confirm email")'}`);
  return { label, email, id: data.user.id, client, token: data.session.access_token };
}
const uploadId = () => randomBytes(9).toString('base64url').replace(/[^A-Za-z0-9_-]/g, 'x');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

// ---- results
const results = [];
async function test(id, who, action, expected, run) {
  try {
    const o = await run();
    results.push({ id, who, action, expected, status: o.status ?? (o.pass ? 'PASS' : 'FAIL'), actual: o.actual });
  } catch (error) {
    results.push({ id, who, action, expected, status: 'FAIL', actual: `test crashed: ${error.message}` });
  }
  const last = results[results.length - 1];
  console.log(`${last.status.padEnd(7)} ${id} ${who}: ${action}`);
}

// ---- helpers
async function addDocument(user, profileId, name, bytes, mime) {
  const path = `${profileId}/${uploadId()}/${name}`;
  const up = await user.client.storage.from(BUCKET).upload(path, bytes, { contentType: mime, upsert: false });
  if (up.error) throw new Error(`upload ${name}: ${up.error.message}`);
  const ins = await user.client.from('medical_documents')
    .insert({ profile_id: profileId, title: `Synthetic ${name}`, category: 'scan', relevant_date: '2026-12-01', storage_path: path, original_file_name: name, mime_type: mime })
    .select().single();
  if (ins.error) throw new Error(`insert ${name}: ${ins.error.message}`);
  return { id: ins.data.id, path, sha: sha(bytes), size: bytes.length, mime };
}
async function viaFunction(token, documentId, method = 'POST') {
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(FUNCTION_URL, { method, headers, body: method === 'POST' ? JSON.stringify({ documentId }) : undefined });
  const body = Buffer.from(await res.arrayBuffer());
  return { status: res.status, body, headers: res.headers };
}
async function direct(user, path) {
  const res = await fetch(`${url}/storage/v1/object/authenticated/${BUCKET}/${path}`, { headers: { Authorization: `Bearer ${user.token}`, apikey: key } });
  await res.arrayBuffer();
  return { status: res.status, cache: res.headers.get('cf-cache-status') ?? '-' };
}
const fnOk = (r, doc) => r.status === 200 && sha(r.body) === doc.sha && r.body.length === doc.size;
const show = (r) => `HTTP ${r.status}${r.status === 200 ? ` ${r.body.length} bytes` : ` ${r.body.toString('utf8').slice(0, 60)}`}`;

async function main() {
  // ================= Phase 1: before the change
  const A = await makeUser('A');
  const B = await makeUser('B');
  const C = await makeUser('C');
  const D = await makeUser('D');
  const mk = async (name) => (await A.client.from('family_profiles').insert({ name, date_of_birth: '1970-01-01', time_zone: 'Africa/Cairo' }).select().single()).data;
  const P = await mk('Synthetic Secure P');
  const Q = await mk('Synthetic Secure Q');
  const P2 = await mk('Synthetic Secure P2'); // for the pending-profile test
  const inv = await A.client.rpc('invite_by_email', { p_profile_id: P.id, p_email: B.email });
  if (inv.error) throw new Error(`invite B: ${inv.error.message}`);
  const acc = await B.client.rpc('respond_to_invitation', { p_invitation_id: inv.data.id, p_expected_version: inv.data.version, p_accept: true });
  if (acc.error) throw new Error(`accept B: ${acc.error.message}`);
  const invC = await A.client.rpc('invite_by_email', { p_profile_id: P.id, p_email: C.email });
  if (invC.error) throw new Error(`invite C: ${invC.error.message}`);

  const small = await addDocument(A, P.id, 'report.pdf', randomBytes(4096), 'application/pdf');
  const big = await addDocument(A, P.id, 'limit.pdf', randomBytes(MAX_BYTES), 'application/pdf');
  const warmed = await addDocument(A, P.id, 'warmed.jpg', randomBytes(2048), 'image/jpeg');
  const pendingDoc = await addDocument(A, P.id, 'pending.png', randomBytes(2048), 'image/png');
  const inQ = await addDocument(A, Q.id, 'other-profile.pdf', randomBytes(2048), 'application/pdf');
  const inP2 = await addDocument(A, P2.id, 'deleted-profile.pdf', randomBytes(2048), 'application/pdf');

  // warm B's CDN cache for `warmed` through the OLD direct path (two requests)
  const w1 = await direct(B, warmed.path);
  const w2 = await direct(B, warmed.path);
  const warmedBeforeChange = w1.status === 200 && w2.status === 200;
  console.log(`phase 1: direct downloads of the warmed file as B: ${w1.status}/${w1.cache}, ${w2.status}/${w2.cache}`);

  console.log('\n=== OPERATOR STEPS (test project only) ===');
  console.log('1. Apply supabase/migrations/20261203000100_medical_documents_secure_download.sql');
  console.log('2. Deploy the Edge Function: supabase functions deploy download-document');
  console.log(`3. In the SQL Editor: update public.medical_documents set deletion_pending = true where id = '${pendingDoc.id}';`);
  console.log(`4. Create the file ${GO_FILE}`);
  console.log('Waiting for the go-file (up to 30 minutes)...\n');
  const deadline = Date.now() + 30 * 60 * 1000;
  while (!existsSync(GO_FILE)) {
    if (Date.now() > deadline) throw new Error('no go-file within 30 minutes');
    await new Promise((r) => setTimeout(r, 1000));
  }
  rmSync(GO_FILE, { force: true });

  // ================= Phase 2: after the change
  await test(1, 'A', 'creator downloads via the function', '200, exact bytes', async () => {
    const r = await viaFunction(A.token, small.id);
    return { pass: fnOk(r, small), actual: show(r) };
  });
  await test(2, 'A', 'response headers', 'no-store, nosniff, attachment, safe type, no redirect', async () => {
    const r = await viaFunction(A.token, small.id);
    const h = (n) => r.headers.get(n) ?? '';
    const ok = h('cache-control').includes('no-store') && h('cache-control').includes('private') && h('x-content-type-options') === 'nosniff'
      && h('content-disposition').startsWith('attachment;') && h('content-type').startsWith('application/pdf') && !h('location');
    return { pass: ok, actual: `cache-control "${h('cache-control')}"; type "${h('content-type')}"; disposition "${h('content-disposition')}"; cf-cache-status "${h('cf-cache-status') || '-'}"` };
  });
  await test(3, 'B', 'accepted member downloads via the function', '200, exact bytes', async () => {
    const r = await viaFunction(B.token, small.id);
    return { pass: fnOk(r, small), actual: show(r) };
  });
  await test(4, 'B', 'repeated downloads while access is valid (3x)', '200 each, never a cache HIT', async () => {
    const rs = [await viaFunction(B.token, small.id), await viaFunction(B.token, small.id), await viaFunction(B.token, small.id)];
    const ok = rs.every((r) => fnOk(r, small) && (r.headers.get('cf-cache-status') ?? '-') !== 'HIT');
    return { pass: ok, actual: rs.map((r) => `${r.status}/${r.headers.get('cf-cache-status') ?? '-'}`).join(' ') };
  });
  await test(5, 'A', 'download the 10,485,760-byte file via the function', '200, exact size and hash', async () => {
    const r = await viaFunction(A.token, big.id);
    return { pass: fnOk(r, big), actual: show(r) };
  });
  await test(6, 'C / D', 'pending invitee and outsider', '404 for both', async () => {
    const c = await viaFunction(C.token, small.id);
    const d = await viaFunction(D.token, small.id);
    return { pass: c.status === 404 && d.status === 404, actual: `C ${show(c)}; D ${show(d)}` };
  });
  await test(7, 'anon', 'no token / malformed token', '401', async () => {
    const none = await viaFunction(null, small.id);
    const bad = await viaFunction('not-a-token', small.id);
    return { pass: none.status === 401 && bad.status === 401, actual: `none ${show(none)}; bad ${show(bad)}` };
  });
  await test(8, 'A', 'malformed id, a storage path instead of an id, unknown uuid, GET', '400, 400, 404, 405', async () => {
    const a = await viaFunction(A.token, 'abc');
    const b = await viaFunction(A.token, small.path);
    const c = await viaFunction(A.token, '00000000-0000-4000-8000-000000000000');
    const d = await viaFunction(A.token, small.id, 'GET');
    return { pass: a.status === 400 && b.status === 400 && c.status === 404 && d.status === 405, actual: `${a.status} ${b.status} ${c.status} ${d.status}` };
  });
  await test(9, 'B', 'document id of profile Q (no access)', '404', async () => {
    const r = await viaFunction(B.token, inQ.id);
    return { pass: r.status === 404, actual: show(r) };
  });
  await test(10, 'A', 'document marked pending deletion (operator step 3)', '404', async () => {
    const r = await viaFunction(A.token, pendingDoc.id);
    return { pass: r.status === 404, actual: show(r) };
  });
  await test(11, 'A', 'FRESH direct Storage download (never fetched directly)', 'refused', async () => {
    const r = await direct(A, small.path);
    return { pass: r.status !== 200, actual: `HTTP ${r.status} cf-cache-status ${r.cache}` };
  });
  await test(12, 'A', 'createSignedUrl for the bucket', 'refused', async () => {
    const { data, error } = await A.client.storage.from(BUCKET).createSignedUrl(small.path, 60);
    return { pass: !!error && !data?.signedUrl, actual: error ? error.message : 'SIGNED URL CREATED' };
  });
  await test(13, 'A', 'upload + row + function download after the policy change', 'all succeed', async () => {
    const doc = await addDocument(A, P.id, 'after-change.webp', randomBytes(3000), 'image/webp');
    const r = await viaFunction(A.token, doc.id);
    return { pass: fnOk(r, doc), actual: `row ${doc.id.slice(0, 8)}…; function ${show(r)}` };
  });
  await test(14, 'B', 'direct download of the file B warmed BEFORE the change', 'refused, or WINDOW if served from the earlier cache', async () => {
    if (!warmedBeforeChange) return { status: 'N/A', actual: 'phase 1 did not warm the cache' };
    const r = await direct(B, warmed.path);
    if (r.status === 200) return { status: 'WINDOW', actual: `HTTP 200 cf-cache-status ${r.cache} (cached before the change; served until B's token expires or the entry is evicted/purged)` };
    return { pass: true, actual: `HTTP ${r.status} cf-cache-status ${r.cache}` };
  });
  // revocation after a successful download
  const before = await viaFunction(B.token, small.id);
  const rv = await A.client.rpc('revoke_member', { p_profile_id: P.id, p_user_id: B.id });
  await test(15, 'B', 'same token, same function request after revoke_member', '404 (was 200 just before)', async () => {
    if (rv.error) return { status: 'BLOCKED', actual: `revoke failed: ${rv.error.message}` };
    const after = await viaFunction(B.token, small.id);
    return { pass: before.status === 200 && after.status === 404, actual: `before ${before.status}; after ${show(after)}` };
  });
  await test(16, 'B', 'same token, same direct URL of the warmed file after revoke_member', 'refused, or WINDOW (pre-change cache)', async () => {
    if (!warmedBeforeChange) return { status: 'N/A', actual: 'phase 1 did not warm the cache' };
    const r = await direct(B, warmed.path);
    if (r.status === 200) return { status: 'WINDOW', actual: `HTTP 200 cf-cache-status ${r.cache} (pre-change cache entry)` };
    return { pass: true, actual: `HTTP ${r.status} cf-cache-status ${r.cache}` };
  });
  await test(17, 'A', 'after request_profile_deletion(P2): function download', '404', async () => {
    const ver = (await A.client.from('family_profiles').select('version').eq('id', P2.id).single()).data?.version;
    const del = await A.client.rpc('request_profile_deletion', { p_profile_id: P2.id, p_expected_version: ver });
    if (del.error) return { status: 'BLOCKED', actual: `request_profile_deletion failed: ${del.error.message}` };
    const r = await viaFunction(A.token, inP2.id);
    return { pass: r.status === 404, actual: show(r) };
  });
  await test(18, 'A', 'signed-out session token', '401', async () => {
    const tokenBefore = A.token;
    await A.client.auth.signOut();
    const r = await viaFunction(tokenBefore, small.id);
    return { pass: r.status === 401, actual: show(r) };
  });

  // ---- report
  results.sort((a, b) => a.id - b.id);
  const count = (s) => results.filter((r) => r.status === s).length;
  const lines = [
    `# Secure download test results - run ${runId}`,
    '',
    'Accounts: A creator, B accepted member (revoked before 15), C pending invitee, D outsider, anonymous. Synthetic data only.',
    `Phase 1 warmed B's direct-download cache before the change: ${warmedBeforeChange ? `yes (${w1.status}/${w1.cache}, ${w2.status}/${w2.cache})` : 'no'}.`,
    '',
    `**${count('PASS')} passed, ${count('FAIL')} failed, ${count('BLOCKED')} blocked, ${count('N/A')} not applicable, ${count('WINDOW')} served from a pre-change cache.**`,
    '',
    '| # | Who | Action | Expected | Result | Actual |',
    '|---|---|---|---|---|---|',
    ...results.map((r) => `| ${r.id} | ${r.who} | ${r.action} | ${r.expected} | ${r.status} | ${String(r.actual).replace(/\|/g, '/')} |`),
    '',
    'Note: files a user already downloaded stay on that user\'s device; nothing here can erase local copies.',
    '',
  ];
  const dir = join(here, 'results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `secure-download-${runId}.md`);
  writeFileSync(file, lines.join('\n'));
  console.log(`\nResults written to ${file}`);
}

main().catch((error) => {
  console.error(`Set-up failed: ${error.message}`);
  process.exit(1);
});
