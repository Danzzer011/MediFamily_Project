// Live checks for the core symptoms migration (Saged's FR10, 20261208130000_symptoms.sql) on the TEST project.
// Run only after the migration is applied there (Mohab's conditional approval, 8 Dec). Voice is not covered (held).
//
//   node supabase/tests/run-symptoms-tests.mjs --run-synthetic <test project ref>
//
// Publishable key only (from .env.local). Synthetic accounts (random passwords, never printed or stored) and
// synthetic rows only; it changes only the data it creates and deletes its profiles at the end through the
// delete-profile Edge Function. Ids, tokens, keys and the project address are never printed or written.
// Accounts: A (creator of P and Q), B (accepted member of P, revoked later), D (outsider).
// Results: supabase/tests/results/symptoms-live-<run>.md
import { createClient } from '@supabase/supabase-js';
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, '..', '..');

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
if (mode !== '--run-synthetic' || !/^[a-z0-9]{20}$/.test(confirmedRef ?? '') || extraArgs.length > 0 ||
    url !== `https://${confirmedRef}.supabase.co` || !isPublishableKey(key)) {
  console.error('Confirm the approved test project with --run-synthetic <project ref>, and configure its URL and publishable key in .env.local.');
  process.exit(2);
}

const runId = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '-' + randomBytes(2).toString('hex');
const newClient = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

async function makeUser(label) {
  const client = newClient();
  const email = `mf-sym-${runId.toLowerCase()}-${label.toLowerCase()}@example.com`;
  const { data, error } = await client.auth.signUp({ email, password: randomBytes(18).toString('base64url') });
  if (error || !data.session) throw new Error(`register ${label} failed`);
  return { label, email, id: data.user.id, client, token: data.session.access_token };
}

async function createProfile(user, name) {
  const { data, error } = await user.client.from('family_profiles')
    .insert({ name, date_of_birth: '1960-01-01' }).select('id, version').single();
  if (error) throw new Error('create profile failed');
  return data;
}

async function deleteProfile(user, profileId) {
  const version = (await user.client.from('family_profiles').select('version').eq('id', profileId).single()).data?.version;
  const response = await fetch(`${url}/functions/v1/delete-profile`, {
    method: 'POST',
    headers: { apikey: key, 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ profileId, expectedVersion: version }),
  });
  return response.status;
}

const symptomFields = (overrides = {}) => ({
  name: 'Synthetic headache',
  severity: 4,
  started_at: '2026-12-08T09:00:00Z',
  duration_minutes: 30,
  notes: 'synthetic test row',
  body_area: 'head',
  ...overrides,
});
const updateArgs = (profileId, symptomId, version, overrides = {}) => {
  const f = symptomFields(overrides);
  return {
    p_profile_id: profileId, p_symptom_id: symptomId, p_expected_version: version, p_name: f.name,
    p_severity: f.severity, p_started_at: f.started_at, p_duration_minutes: f.duration_minutes,
    p_notes: f.notes, p_body_area: f.body_area,
  };
};
const errorText = (error) => (error ? `${error.code ?? ''} ${error.message ?? ''}`.trim() : 'no error');
const hasError = (error, word) => Boolean(error) && (`${error.code} ${error.message}`).includes(word);

const results = [];
async function test(id, who, action, expected, run) {
  try {
    const outcome = await run();
    results.push({ id, who, action, expected, status: outcome.pass ? 'PASS' : 'FAIL', actual: outcome.actual });
  } catch {
    results.push({ id, who, action, expected, status: 'FAIL', actual: 'Test could not complete.' });
  }
}
async function visibleCount(user, profileId) {
  const { data, error } = await user.client.from('symptoms').select('id').eq('profile_id', profileId);
  return error ? 'error' : data.length;
}
async function readSymptom(user, symptomId) {
  return (await user.client.from('symptoms').select('*').eq('id', symptomId).maybeSingle()).data;
}

// ---------------------------------------------------------------- setup
const A = await makeUser('A');
const B = await makeUser('B');
const D = await makeUser('D');
const P = await createProfile(A, `Synthetic symptoms P ${runId}`);
const Q = await createProfile(A, `Synthetic symptoms Q ${runId}`);
{
  const inv = await A.client.rpc('invite_by_email', { p_profile_id: P.id, p_email: B.email });
  if (inv.error) throw new Error('invite failed');
  const acc = await B.client.rpc('respond_to_invitation', { p_invitation_id: inv.data.id, p_expected_version: inv.data.version, p_accept: true });
  if (acc.error) throw new Error('accept failed');
}
let s1 = null;

// ---------------------------------------------------------------- insert and visibility
await test('Y1', 'A (creator)', 'add a symptom to P (sends version 7)', 'saved, version forced to 1', async () => {
  const { data, error } = await A.client.from('symptoms').insert({ profile_id: P.id, ...symptomFields(), version: 7 }).select('*').single();
  s1 = data;
  return { pass: !error && data?.version === 1, actual: error ? errorText(error) : `saved, version ${data.version}` };
});
await test('Y2', 'B (member), D (outsider), anon', 'read P\'s symptoms', 'B 1, D 0, anon 0 or refused', async () => {
  const b = await visibleCount(B, P.id);
  const d = await visibleCount(D, P.id);
  const anon = await newClient().from('symptoms').select('id').eq('profile_id', P.id);
  const anonSees = anon.error ? 'refused' : anon.data.length;
  return { pass: b === 1 && d === 0 && (anonSees === 'refused' || anonSees === 0), actual: `B ${b}, D ${d}, anon ${anonSees}` };
});
await test('Y3', 'D (outsider)', 'add a symptom to P', 'refused (RLS)', async () => {
  const { error } = await D.client.from('symptoms').insert({ profile_id: P.id, ...symptomFields() });
  return { pass: Boolean(error), actual: errorText(error) };
});
await test('Y4', 'A', 'invalid values (severity 11, empty name, unknown body area)', 'all three refused', async () => {
  const r1 = await A.client.from('symptoms').insert({ profile_id: P.id, ...symptomFields({ severity: 11 }) });
  const r2 = await A.client.from('symptoms').insert({ profile_id: P.id, ...symptomFields({ name: '   ' }) });
  const r3 = await A.client.from('symptoms').insert({ profile_id: P.id, ...symptomFields({ body_area: 'tail' }) });
  return { pass: Boolean(r1.error && r2.error && r3.error), actual: `${r1.error ? 'refused' : 'saved'}, ${r2.error ? 'refused' : 'saved'}, ${r3.error ? 'refused' : 'saved'}` };
});

// ---------------------------------------------------------------- no direct changes
await test('Y5', 'A (creator)', 'direct UPDATE and DELETE on the table', 'both refused, row unchanged', async () => {
  const u = await A.client.from('symptoms').update({ severity: 9 }).eq('id', s1.id).select('id');
  const d = await A.client.from('symptoms').delete().eq('id', s1.id).select('id');
  const row = await readSymptom(A, s1.id);
  const refused = (r) => Boolean(r.error) || (r.data?.length ?? 0) === 0;
  return { pass: refused(u) && refused(d) && row?.severity === 4 && row?.version === 1,
           actual: `update ${u.error ? 'refused' : `${u.data.length} rows`}, delete ${d.error ? 'refused' : `${d.data.length} rows`}, row ${row ? `severity ${row.severity} v${row.version}` : 'missing'}` };
});

// ---------------------------------------------------------------- update_symptom
await test('Y6', 'B (member)', 'update_symptom with version 1', 'saved, version 2, name trimmed', async () => {
  const { data, error } = await B.client.rpc('update_symptom', updateArgs(P.id, s1.id, 1, { name: '  Synthetic migraine  ', severity: 6 }));
  return { pass: !error && data?.version === 2 && data?.name === 'Synthetic migraine' && data?.severity === 6,
           actual: error ? errorText(error) : `version ${data.version}, name ${data.name === 'Synthetic migraine' ? 'trimmed' : 'not trimmed'}` };
});
await test('Y7', 'A', 'update_symptom with the old version 1', 'stale_record, unchanged', async () => {
  const { error } = await A.client.rpc('update_symptom', updateArgs(P.id, s1.id, 1, { severity: 2 }));
  const row = await readSymptom(A, s1.id);
  return { pass: hasError(error, 'stale_record') && row?.severity === 6, actual: `${errorText(error)}; severity ${row?.severity}` };
});
await test('Y8', 'D (outsider)', 'update_symptom and delete_symptom on P', 'not_found, unchanged', async () => {
  const u = await D.client.rpc('update_symptom', updateArgs(P.id, s1.id, 2, { severity: 1 }));
  const d = await D.client.rpc('delete_symptom', { p_profile_id: P.id, p_symptom_id: s1.id, p_expected_version: 2 });
  const row = await readSymptom(A, s1.id);
  return { pass: hasError(u.error, 'not_found') && hasError(d.error, 'not_found') && row?.version === 2,
           actual: `update: ${errorText(u.error)}; delete: ${errorText(d.error)}; row v${row?.version}` };
});
await test('Y9', 'A', 'update_symptom with severity 11 and with an empty name', 'both refused, unchanged', async () => {
  const r1 = await A.client.rpc('update_symptom', updateArgs(P.id, s1.id, 2, { severity: 11 }));
  const r2 = await A.client.rpc('update_symptom', updateArgs(P.id, s1.id, 2, { name: ' ' }));
  const row = await readSymptom(A, s1.id);
  return { pass: Boolean(r1.error && r2.error) && row?.version === 2 && row?.severity === 6,
           actual: `${r1.error ? 'refused' : 'saved'}, ${hasError(r2.error, 'validation') ? 'refused (validation)' : r2.error ? 'refused' : 'saved'}; row v${row?.version}` };
});
await test('Y10', 'A', 'update_symptom with the symptom id but another profile (Q)', 'stale_record or not_found, unchanged', async () => {
  const { error } = await A.client.rpc('update_symptom', updateArgs(Q.id, s1.id, 2, { severity: 1 }));
  const row = await readSymptom(A, s1.id);
  return { pass: (hasError(error, 'stale_record') || hasError(error, 'not_found')) && row?.severity === 6, actual: `${errorText(error)}; severity ${row?.severity}` };
});

// ---------------------------------------------------------------- revoking access
await test('Y11', 'A revokes B', 'B reads and updates P\'s symptom afterwards', 'B sees 0, update not_found', async () => {
  const rev = await A.client.rpc('revoke_member', { p_profile_id: P.id, p_user_id: B.id });
  if (rev.error) return { pass: false, actual: `revoke failed: ${errorText(rev.error)}` };
  const b = await visibleCount(B, P.id);
  const u = await B.client.rpc('update_symptom', updateArgs(P.id, s1.id, 2, { severity: 1 }));
  return { pass: b === 0 && hasError(u.error, 'not_found'), actual: `B sees ${b}; update: ${errorText(u.error)}` };
});

// ---------------------------------------------------------------- delete_symptom
await test('Y12', 'A', 'delete_symptom with the old version, then the current one', 'stale_record, then deleted', async () => {
  const stale = await A.client.rpc('delete_symptom', { p_profile_id: P.id, p_symptom_id: s1.id, p_expected_version: 1 });
  const stillThere = (await readSymptom(A, s1.id)) !== null;
  const ok = await A.client.rpc('delete_symptom', { p_profile_id: P.id, p_symptom_id: s1.id, p_expected_version: 2 });
  const gone = (await readSymptom(A, s1.id)) === null;
  return { pass: hasError(stale.error, 'stale_record') && stillThere && !ok.error && gone,
           actual: `${errorText(stale.error)}; then ${ok.error ? errorText(ok.error) : 'deleted'}, ${gone ? 'gone' : 'still there'}` };
});

// ---------------------------------------------------------------- profile deletion cascades
await test('Y13', 'A (creator)', 'delete Q (2 symptoms) with delete-profile', '200, Q and its symptoms gone', async () => {
  const add1 = await A.client.from('symptoms').insert({ profile_id: Q.id, ...symptomFields() });
  const add2 = await A.client.from('symptoms').insert({ profile_id: Q.id, ...symptomFields({ name: 'Synthetic cough', body_area: 'chest' }) });
  const before = await visibleCount(A, Q.id);
  if (add1.error || add2.error || before !== 2) return { pass: false, actual: `setup: ${before} symptoms on Q` };
  const status = await deleteProfile(A, Q.id);
  const after = await visibleCount(A, Q.id);
  const profile = await A.client.from('family_profiles').select('id').eq('id', Q.id);
  return { pass: status === 200 && after === 0 && profile.data?.length === 0, actual: `${status}; symptoms visible ${after}; profile ${profile.data?.length === 0 ? 'gone' : 'still there'}` };
});
await test('Y14', 'A (creator)', 'add one symptom to P, then delete P with delete-profile', '200, P gone', async () => {
  await A.client.from('symptoms').insert({ profile_id: P.id, ...symptomFields() });
  const status = await deleteProfile(A, P.id);
  const profile = await A.client.from('family_profiles').select('id').eq('id', P.id);
  return { pass: status === 200 && profile.data?.length === 0, actual: `${status}; profile ${profile.data?.length === 0 ? 'gone' : 'still there'}` };
});

// ---------------------------------------------------------------- results
const passed = results.filter((r) => r.status === 'PASS').length;
const lines = [
  `# Symptoms (core migration) – live checks on the test project`,
  ``,
  `Run ${runId}. Synthetic accounts: 3 (mf-sym-<run>-a/b/d). Voice migration not applied (held).`,
  ``,
  `**${passed}/${results.length} PASS**`,
  ``,
  `| # | Who | Action | Expected | Result | Actual |`,
  `|---|---|---|---|---|---|`,
  ...results.map((r) => `| ${r.id} | ${r.who} | ${r.action} | ${r.expected} | ${r.status} | ${r.actual.replace(/\|/g, '/')} |`),
  ``,
  `Operator check afterwards (SQL editor): \`select count(*) from public.symptoms\` -> 0, and the profiles of the 3`,
  `synthetic accounts -> 0. The 3 synthetic accounts stay in Auth until removal is approved.`,
];
const outDir = join(here, 'results');
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `symptoms-live-${runId}.md`), lines.join('\n') + '\n');
for (const r of results) console.log(`${r.id} ${r.status}  ${r.action} -> ${r.actual}`);
console.log(`\n${passed}/${results.length} PASS. Results: supabase/tests/results/symptoms-live-${runId}.md`);
