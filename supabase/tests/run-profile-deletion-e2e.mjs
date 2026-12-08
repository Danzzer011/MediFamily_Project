// One end-to-end check of profile deletion on the TEST project with every module's data (Mohab's approval, 8 Dec).
// Uses the deployed delete-profile Edge Function. No deployment, no migration, no flag change.
//
//   node supabase/tests/run-profile-deletion-e2e.mjs --run-synthetic <test project ref>
//
// Publishable key only (from .env.local). New synthetic accounts (random passwords, never printed or stored) and
// synthetic rows only. Ids, tokens, keys, e-mails and the project address are never printed or written.
// Accounts: A (creator of P and of control profile U), B (accepted member of P), D (outsider).
// P holds: medication with stock, prescription with 2 medicines (one linked to the medication) and an attached PDF,
// appointment, weight measurement, symptom, B's membership. U holds a medication and a PDF and must survive.
// After the run it prints one read-only SQL check for the SQL Editor (orphans and Storage objects of P).
// Results: supabase/tests/results/profile-deletion-e2e-<run>.md
import { createClient } from '@supabase/supabase-js';
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
if (mode !== '--run-synthetic' || !/^[a-z0-9]{20}$/.test(confirmedRef ?? '') || extraArgs.length > 0 ||
    url !== `https://${confirmedRef}.supabase.co` || !isPublishableKey(key)) {
  console.error('Confirm the approved test project with --run-synthetic <project ref>, and configure its URL and publishable key in .env.local.');
  process.exit(2);
}

const runId = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '-' + randomBytes(2).toString('hex');
const newClient = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const uploadId = () => randomBytes(9).toString('base64url').replace(/[^A-Za-z0-9_-]/g, 'x');
const syntheticPdf = (label) => Buffer.from(`%PDF-1.4\n% synthetic MediFamily deletion test ${label} ${runId}\n%%EOF\n`);

async function makeUser(label) {
  const client = newClient();
  const email = `mf-e2e-${runId.toLowerCase()}-${label.toLowerCase()}@example.com`;
  const { data, error } = await client.auth.signUp({ email, password: randomBytes(18).toString('base64url') });
  if (error || !data.session) throw new Error(`register ${label} failed`);
  return { label, email, id: data.user.id, client, token: data.session.access_token };
}

function must(result, what) {
  if (result.error) throw new Error(`${what}: ${result.error.code ?? ''} ${result.error.message ?? ''}`.trim());
  return result.data;
}

async function createProfile(user, name) {
  return must(await user.client.from('family_profiles').insert({ name, date_of_birth: '1960-01-01' }).select('id, version').single(), 'profile');
}

async function addMedication(user, profileId, name) {
  return must(await user.client.from('medications').insert({
    profile_id: profileId, name, dosage_instructions: '1 tablet', reminder_times: ['08:00', '20:00'],
    treatment_start: '2026-12-01', treatment_end: null,
  }).select('id, version').single(), 'medication');
}

async function addDocument(user, profileId, label) {
  const path = `${profileId}/${uploadId()}/synthetic-${label}.pdf`;
  const up = await user.client.storage.from(BUCKET).upload(path, syntheticPdf(label), { contentType: 'application/pdf', upsert: false });
  if (up.error) throw new Error(`upload ${label}: ${up.error.message}`);
  const row = must(await user.client.from('medical_documents').insert({
    profile_id: profileId, title: `Synthetic ${label}`, category: 'prescription', relevant_date: '2026-12-01',
    storage_path: path, original_file_name: `synthetic-${label}.pdf`, mime_type: 'application/pdf',
  }).select('id, version').single(), `document ${label}`);
  return { ...row, path };
}

async function callDelete(user, profileId) {
  const version = (await user.client.from('family_profiles').select('version').eq('id', profileId).maybeSingle()).data?.version ?? 1;
  const response = await fetch(`${url}/functions/v1/delete-profile`, {
    method: 'POST',
    headers: { apikey: key, 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ profileId, expectedVersion: version }),
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    /* no body */
  }
  return { status: response.status, body };
}
const statusText = (r) => `${r.status}${r.body?.error ? ` ${r.body.error}` : r.body?.deleted ? ' deleted' : ''}`;

const TABLES = ['medications', 'prescriptions', 'prescription_medicines', 'medical_documents', 'appointments',
  'health_measurements', 'symptoms', 'profile_members', 'profile_invitations'];
async function counts(user, profileId) {
  const out = {};
  const p = await user.client.from('family_profiles').select('id').eq('id', profileId);
  out.family_profiles = p.error ? `err ${p.error.code}` : p.data.length;
  for (const t of TABLES) {
    const r = await user.client.from(t).select('profile_id').eq('profile_id', profileId);
    out[t] = r.error ? `err ${r.error.code}` : r.data.length;
  }
  return out;
}
const countText = (c) => Object.entries(c).map(([k, v]) => `${k} ${v}`).join(', ');
const allZero = (c) => Object.values(c).every((v) => v === 0);
// Files are served only by the download-document Edge Function (direct Storage reads are refused for clients by design).
async function canDownload(user, documentId) {
  const response = await fetch(`${url}/functions/v1/download-document`, {
    method: 'POST',
    headers: { apikey: key, 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ documentId }),
  });
  if (response.status !== 200) return false;
  return Buffer.from(await response.arrayBuffer()).subarray(0, 4).toString() === '%PDF';
}

const results = [];
async function test(id, who, action, expected, run) {
  try {
    const o = await run();
    results.push({ id, who, action, expected, status: o.pass ? 'PASS' : 'FAIL', actual: o.actual });
  } catch (error) {
    results.push({ id, who, action, expected, status: 'FAIL', actual: `Test could not complete (${error?.message ?? 'error'}).` });
  }
  const last = results[results.length - 1];
  console.log(`${last.status.padEnd(5)} ${id} ${who}: ${action}`);
}

// ---------------- setup
const [A, B, D] = await Promise.all(['A', 'B', 'D'].map(makeUser));
const P = await createProfile(A, `Synthetic E2E P ${runId}`);
const U = await createProfile(A, `Synthetic E2E control U ${runId}`);

const inv = must(await A.client.rpc('invite_by_email', { p_profile_id: P.id, p_email: B.email }), 'invite B');
must(await B.client.rpc('respond_to_invitation', { p_invitation_id: inv.id, p_expected_version: inv.version, p_accept: true }), 'accept B');

const M = await addMedication(A, P.id, 'Synthetic Testamox 500 mg');
must(await A.client.rpc('update_medication_stock', {
  p_profile_id: P.id, p_medication_id: M.id, p_expected_version: M.version,
  p_remaining_quantity: 5, p_stock_unit: 'tablets', p_refill_threshold: 7,
}), 'stock');
const X = await addDocument(A, P.id, 'x');
must(await A.client.rpc('save_prescription', {
  p_profile_id: P.id, p_prescription_id: null, p_expected_version: null,
  p_doctor_name: 'Dr. Synthetic E2E', p_speciality: 'Cardiology', p_visit_date: '2026-12-01',
  p_attachment_document_id: X.id,
  p_medicines: [
    { id: null, medicine_name: 'Synthetic Testamox 500 mg', dosage_instructions: 'Every 12 hours', medication_id: M.id },
    { id: null, medicine_name: 'Synthetic Paracetamol 500 mg', dosage_instructions: null, medication_id: null },
  ],
}), 'prescription');
must(await A.client.from('appointments').insert({ profile_id: P.id, doctor_name: 'Dr. Synthetic E2E', starts_at: '2026-12-20T10:00:00Z', location: 'Synthetic clinic', notes: 'synthetic', status: 'scheduled' }), 'appointment');
must(await A.client.from('health_measurements').insert({ profile_id: P.id, measurement_type: 'weight', measured_at: '2026-12-08T08:00:00Z', value: 70, unit: 'kg' }), 'measurement');
must(await A.client.from('symptoms').insert({ profile_id: P.id, name: 'Synthetic headache', severity: 4, started_at: '2026-12-08T09:00:00Z', duration_minutes: 30, notes: 'synthetic', body_area: 'head' }), 'symptom');

await addMedication(A, U.id, 'Synthetic control medication');
const Y = await addDocument(A, U.id, 'y');

// ---------------- checks
await test('E0', 'A creator, B member', 'P has every kind of record; A and B can read them; both download the PDF', 'every table >= 1 for A and B; A and B download the PDF', async () => {
  const a = await counts(A, P.id);
  const b = await counts(B, P.id);
  const expected = { family_profiles: 1, medications: 1, prescriptions: 1, prescription_medicines: 2, medical_documents: 1, appointments: 1, health_measurements: 1, symptoms: 1, profile_members: 1, profile_invitations: 1 };
  const ok = Object.entries(expected).every(([k, v]) => a[k] === v);
  const bOk = ['family_profiles', 'medications', 'prescriptions', 'medical_documents', 'appointments', 'health_measurements', 'symptoms'].every((k) => b[k] >= 1);
  const pdf = (await canDownload(B, X.id)) && (await canDownload(A, X.id));
  return { pass: ok && bOk && pdf, actual: `A: ${countText(a)}; B sees all: ${bOk}; A and B PDF: ${pdf}` };
});

await test('E1', 'B member', 'delete P with delete-profile', '403 not_allowed; P unchanged', async () => {
  const before = await counts(A, P.id);
  const r = await callDelete(B, P.id);
  const after = await counts(A, P.id);
  return { pass: r.status === 403 && r.body?.error === 'not_allowed' && countText(before) === countText(after), actual: `${statusText(r)}; unchanged: ${countText(before) === countText(after)}` };
});

await test('E2', 'D outsider', 'delete P with delete-profile', '404 not_found; P unchanged', async () => {
  const before = await counts(A, P.id);
  const r = await callDelete(D, P.id);
  const after = await counts(A, P.id);
  return { pass: r.status === 404 && r.body?.error === 'not_found' && countText(before) === countText(after), actual: `${statusText(r)}; unchanged: ${countText(before) === countText(after)}` };
});

const deletion = await callDelete(A, P.id);
await test('E3', 'A creator', 'delete P with delete-profile', '200 deleted', async () => ({
  pass: deletion.status === 200 && deletion.body?.deleted === true, actual: statusText(deletion),
}));

await test('E4', 'A creator', 'records of P after deletion', '0 in every table', async () => {
  const c = await counts(A, P.id);
  return { pass: allZero(c), actual: countText(c) };
});

await test('E5', 'B former member', 'P, its records and the PDF after deletion', '0 rows everywhere; PDF not downloadable; P not in B\'s list', async () => {
  const c = await counts(B, P.id);
  const pdf = await canDownload(B, X.id);
  const list = await B.client.from('family_profiles').select('id');
  return { pass: allZero(c) && !pdf && (list.data ?? []).length === 0, actual: `${countText(c)}; PDF ${pdf ? 'downloadable' : 'not downloadable'}; B's profiles ${(list.data ?? []).length}` };
});

await test('E6', 'A creator', 'the attached PDF after deletion', 'not downloadable (physical removal: operator SQL check)', async () => {
  const pdf = await canDownload(A, X.id);
  return { pass: !pdf, actual: `PDF ${pdf ? 'downloadable' : 'not downloadable'}` };
});

await test('E7', 'A creator', 'control profile U and its PDF', 'unchanged: U, 1 medication, 1 document, PDF downloadable', async () => {
  const c = await counts(A, U.id);
  const pdf = await canDownload(A, Y.id);
  const ok = c.family_profiles === 1 && c.medications === 1 && c.medical_documents === 1 && pdf;
  return { pass: ok, actual: `profile ${c.family_profiles}, medications ${c.medications}, documents ${c.medical_documents}; PDF ${pdf ? 'downloadable' : 'missing'}` };
});

await test('E8', 'A creator', 'the same deletion again', '404 not_found (already deleted)', async () => {
  const r = await callDelete(A, P.id);
  return { pass: r.status === 404 && r.body?.error === 'not_found', actual: statusText(r) };
});

// ---------------- report
const dir = join(projectRoot, 'supabase', 'tests', 'results');
mkdirSync(dir, { recursive: true });
const file = join(dir, `profile-deletion-e2e-${runId}.md`);
const lines = [
  `# Profile deletion end to end, run ${runId} (test project)`,
  '',
  'Deployed delete-profile Edge Function, publishable key only, new synthetic accounts and rows only. Both deletion flags unchanged.',
  'P: medication with stock, prescription with 2 medicines (one linked) and an attached PDF, appointment, weight, symptom, member B.',
  'U: control profile of the same creator with a medication and a PDF.',
  '',
  '| # | Who | Action | Expected | Result | Actual |',
  '|---|---|---|---|---|---|',
  ...results.map((r) => `| ${r.id} | ${r.who} | ${r.action} | ${r.expected} | ${r.status} | ${r.actual} |`),
  '',
  `Totals: PASS ${results.filter((r) => r.status === 'PASS').length}, FAIL ${results.filter((r) => r.status === 'FAIL').length}`,
];
writeFileSync(file, lines.join('\n') + '\n');
console.log(`\nResults: ${file}`);

// The operator check needs P's id, so it goes to a file outside the repository (E2E_OPERATOR_SQL or the temp folder).
const where = (table, column = 'profile_id') => `select '${table}' as item, count(*)::text as value from public.${table} where ${column} = '${P.id}'`;
const operatorSql = [
  '-- Read only. Every value must be 0.',
  where('family_profiles', 'id'),
  ...TABLES.map((t) => `union all ${where(t)}`),
  `union all select 'storage objects in P''s folder (all buckets)', count(*)::text from storage.objects where name like '${P.id}/%'`,
  `union all select 'prescription medicines linked to P''s medication', count(*)::text from public.prescription_medicines where medication_id = '${M.id}'`,
  'order by 1;',
].join('\n');
const sqlFile = env.E2E_OPERATOR_SQL ?? join(tmpdir(), `profile-deletion-e2e-${runId}.sql`);
writeFileSync(sqlFile, operatorSql + '\n');
console.log(`Operator check (read only, SQL Editor): ${sqlFile}`);
process.exit(results.some((r) => r.status === 'FAIL') ? 1 : 0);
