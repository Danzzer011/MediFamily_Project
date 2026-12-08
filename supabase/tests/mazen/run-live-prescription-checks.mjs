// Live prescription/document integration checks (I1-I8, covering Mohab's D17) on MediFamily-test.
// Run only after 20261208120000_medications_and_stock.sql and 20261208120100_prescriptions.sql are
// applied and post-deploy-checks.sql passes:
//
//   node supabase/tests/mazen/run-live-prescription-checks.mjs --run-synthetic <Medifamily-test project ref>
//
// Publishable key only (from .env.local), synthetic accounts, profiles and files only; tokens, keys,
// paths and e-mails are never printed or recorded. Documents are created the same way as Mohab's
// runner and deleted only through his delete-document Edge Function.
//
// Phase 1: accounts A (creator of P and Q), B (member of P), C (pending invitee of P), D (outsider);
//   medication M in P; documents X and Z in P, Y in Q; then I1, I3-I8.
// Pause: prints one SQL statement for the SQL Editor (marks Z deletion-pending, like an interrupted
//   deletion) and waits for the go-file supabase/tests/mazen/.prescription-live-go-<run>
// Phase 2: I2. Results: supabase/tests/mazen/results/live-prescriptions-<run>.md
// The synthetic fixtures stay in the test project (same as Mohab's runner).
import { createClient } from '@supabase/supabase-js';
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, '..', '..', '..');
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

const runId = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '-' + randomBytes(2).toString('hex');
const GO_FILE = join(here, `.prescription-live-go-${runId}`);
const newClient = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const uploadId = () => randomBytes(9).toString('base64url').replace(/[^A-Za-z0-9_-]/g, 'x');
const syntheticPdf = (label) => Buffer.from(`%PDF-1.4\n% synthetic MediFamily prescription test ${label} ${runId}\n%%EOF\n`);
const errorText = (error) => (error ? String(error.message ?? error.code ?? 'error') : 'ok');

async function makeUser(label) {
  const client = newClient();
  const email = `mf-rx-${runId.toLowerCase()}-${label.toLowerCase()}@example.com`;
  const { data, error } = await client.auth.signUp({ email, password: randomBytes(18).toString('base64url') });
  if (error || !data.session) throw new Error(`register ${label}: ${error?.message ?? 'no session'}`);
  return { label, email, id: data.user.id, client, token: data.session.access_token };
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
  console.log(`${last.status.padEnd(7)} ${id} ${who}: ${action}`);
}

async function addDocument(user, profileId, label) {
  const path = `${profileId}/${uploadId()}/synthetic-${label}.pdf`;
  const up = await user.client.storage.from(BUCKET).upload(path, syntheticPdf(label), { contentType: 'application/pdf', upsert: false });
  if (up.error) throw new Error(`upload ${label}: ${up.error.message}`);
  const ins = await user.client
    .from('medical_documents')
    .insert({ profile_id: profileId, title: `Synthetic ${label}`, category: 'prescription', relevant_date: '2026-12-01', storage_path: path, original_file_name: `synthetic-${label}.pdf`, mime_type: 'application/pdf' })
    .select('id, version, profile_id')
    .single();
  if (ins.error) throw new Error(`insert ${label}: ${ins.error.message}`);
  return { id: ins.data.id, version: ins.data.version, profileId };
}

async function deleteDocument(user, doc) {
  const res = await fetch(`${url.replace(/\/$/, '')}/functions/v1/delete-document`, {
    method: 'POST',
    headers: { apikey: key, 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ documentId: doc.id, profileId: doc.profileId, expectedVersion: doc.version }),
  });
  let json = null;
  try {
    json = JSON.parse(await res.text());
  } catch {
    /* not json */
  }
  return { status: res.status, deleted: json?.deleted === true };
}

const save = (user, profileId, prescriptionId, expectedVersion, attachmentId, medicines) =>
  user.client.rpc('save_prescription', {
    p_profile_id: profileId,
    p_prescription_id: prescriptionId,
    p_expected_version: expectedVersion,
    p_doctor_name: 'Dr. Synthetic Test',
    p_speciality: 'Cardiology',
    p_visit_date: '2026-12-01',
    p_attachment_document_id: attachmentId,
    p_medicines: medicines,
  });

const readRx = (user, id) =>
  user.client
    .from('prescriptions')
    .select('id, version, doctor_name, speciality, visit_date, attachment_document_id, prescription_medicines(id, medicine_name, dosage_instructions, medication_id, position)')
    .eq('id', id)
    .maybeSingle();

const medicineSnapshot = (row) =>
  JSON.stringify([...(row?.prescription_medicines ?? [])].sort((a, b) => a.position - b.position)
    .map((m) => [m.medicine_name, m.dosage_instructions, m.medication_id, m.position]));

async function main() {
  // preflight before any fixture: the tables must exist. The probe runs without a session, and the
  // migrations revoke every anon privilege, so an existing table answers 42501 (permission denied).
  // Only a missing table (42P01, or PostgREST's PGRST205) stops the run.
  const probeRx = await newClient().from('prescriptions').select('id').limit(1);
  if (probeRx.error && probeRx.error.code !== '42501') {
    console.error('The prescriptions table is not available. Apply the migrations first. No fixtures were created.');
    process.exit(1);
  }

  // ---------------- Phase 1: setup
  const [A, B, C, D] = await Promise.all(['A', 'B', 'C', 'D'].map(makeUser));
  const mk = async (name) => {
    const r = await A.client.from('family_profiles').insert({ name, date_of_birth: '1970-01-01', time_zone: 'Africa/Cairo' }).select().single();
    if (r.error) throw new Error(`profile: ${r.error.message}`);
    return r.data;
  };
  const P = await mk(`Synthetic Rx P ${runId}`);
  const Q = await mk(`Synthetic Rx Q ${runId}`);
  const inv = await A.client.rpc('invite_by_email', { p_profile_id: P.id, p_email: B.email });
  if (inv.error) throw new Error(`invite B: ${inv.error.message}`);
  const acc = await B.client.rpc('respond_to_invitation', { p_invitation_id: inv.data.id, p_expected_version: inv.data.version, p_accept: true });
  if (acc.error) throw new Error(`accept B: ${acc.error.message}`);
  const invC = await A.client.rpc('invite_by_email', { p_profile_id: P.id, p_email: C.email }); // stays pending
  if (invC.error) throw new Error(`invite C: ${invC.error.message}`);

  const med = await A.client
    .from('medications')
    .insert({ profile_id: P.id, name: 'Synthetic Testamox 500 mg', dosage_instructions: '1 tablet', reminder_times: ['08:00', '20:00'], treatment_start: '2026-12-01', treatment_end: null })
    .select('id, version, name, dosage_instructions, reminder_times, remaining_quantity')
    .single();
  if (med.error) throw new Error(`medication: ${med.error.message}`);
  const M = med.data;

  const X = await addDocument(A, P.id, 'x');
  const Z = await addDocument(A, P.id, 'z');
  const Y = await addDocument(A, Q.id, 'y');
  const medicines = [
    { id: null, medicine_name: 'Synthetic Testamox 500 mg', dosage_instructions: 'Every 12 hours for 7 days', medication_id: M.id },
    { id: null, medicine_name: 'Synthetic Paracetamol 500 mg', dosage_instructions: null, medication_id: null },
  ];

  // ---------------- Phase 1: checks
  await test('I1', 'A creator', 'save a prescription in P with a document of profile Q', 'validation; nothing saved', async () => {
    const r = await save(A, P.id, null, null, Y.id, medicines);
    const list = await A.client.from('prescriptions').select('id').eq('profile_id', P.id);
    return { pass: /^validation/.test(r.error?.message ?? '') && (list.data ?? []).length === 0, actual: `${errorText(r.error)}; prescriptions in P: ${(list.data ?? []).length}` };
  });

  const created = await save(A, P.id, null, null, X.id, medicines);
  if (created.error) throw new Error(`create R: ${created.error.message}`);
  const R = created.data;
  const before = (await readRx(A, R.id)).data;
  const v = before.version;

  const deletion = await deleteDocument(A, X);
  await test('I3', 'A creator', 'delete the attached document X through the delete-document Edge Function', '200 deleted; X row gone', async () => {
    const row = await A.client.from('medical_documents').select('id').eq('id', X.id).maybeSingle();
    return { pass: deletion.status === 200 && deletion.deleted && !row.data, actual: `HTTP ${deletion.status}${deletion.deleted ? ' deleted' : ''}; row visible: ${!!row.data}` };
  });
  const after = (await readRx(A, R.id)).data;
  await test('I4', 'A creator', 'read R after the deletion', 'attachment_document_id = null', async () => ({
    pass: before.attachment_document_id === X.id && after?.attachment_document_id === null,
    actual: `before linked: ${before.attachment_document_id === X.id}; after: ${after?.attachment_document_id === null ? 'null' : 'not null'}`,
  }));
  await test('I5', 'A creator', 'version of R', `version = v + 1 exactly once (v = ${v})`, async () => ({
    pass: after?.version === v + 1,
    actual: `version ${after?.version}`,
  }));
  await test('I6', 'A creator', 'R, its medicines, profile P and medication M are intact', 'all unchanged except the link and version', async () => {
    const m = await A.client.from('medications').select('id, version, name, dosage_instructions, reminder_times, remaining_quantity').eq('id', M.id).single();
    const p = await A.client.from('family_profiles').select('id, name, version').eq('id', P.id).single();
    const same = after && after.doctor_name === before.doctor_name && after.speciality === before.speciality &&
      after.visit_date === before.visit_date && medicineSnapshot(after) === medicineSnapshot(before) &&
      (after.prescription_medicines ?? []).length === 2;
    const medSame = JSON.stringify(m.data) === JSON.stringify(M);
    const profileOk = !!p.data && p.data.name === P.name && p.data.version === P.version;
    return { pass: same && medSame && profileOk, actual: `prescription ${same}; medication ${medSame}; profile ${profileOk}` };
  });
  await test('I7', 'B member', 'save R with the version loaded before the deletion (still linked to X)', 'stale_record; the link is not restored', async () => {
    const r = await save(B, P.id, R.id, v, X.id, medicines.map((m, i) => ({ ...m, id: before.prescription_medicines.sort((a, b) => a.position - b.position)[i].id })));
    const now = (await readRx(A, R.id)).data;
    return { pass: r.error?.message === 'stale_record' && now?.attachment_document_id === null && now?.version === v + 1, actual: `${errorText(r.error)}; link ${now?.attachment_document_id === null ? 'null' : 'restored'}; version ${now?.version}` };
  });
  await test('I8', 'C pending, D outsider', 'read R; D saves a prescription in P', '0 rows; not_found', async () => {
    const c = await readRx(C, R.id);
    const d = await readRx(D, R.id);
    const w = await save(D, P.id, null, null, null, medicines.map((m) => ({ ...m, medication_id: null })));
    return { pass: !c.data && !d.data && w.error?.message === 'not_found', actual: `C sees ${!!c.data}; D sees ${!!d.data}; D save ${errorText(w.error)}` };
  });

  // ---------------- Pause: mark Z deletion-pending (this run's synthetic row only)
  console.log('\nRun this statement in the SQL Editor of medifamily-test (it only touches this run\'s synthetic document Z):\n');
  console.log(`  select public.begin_document_deletion('${A.id}', '${Z.id}', '${P.id}', ${Z.version});`);
  console.log(`\nThen create the file ${GO_FILE} to continue (waits up to 15 minutes).\n`);
  const deadline = Date.now() + 15 * 60_000;
  while (!existsSync(GO_FILE) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 3000));
  if (existsSync(GO_FILE)) {
    rmSync(GO_FILE);
    await test('I2', 'A creator', 'attach the deletion-pending document Z to a new prescription and to R', 'validation; nothing saved; R unchanged', async () => {
      const n = await save(A, P.id, null, null, Z.id, medicines);
      const current = (await readRx(A, R.id)).data;
      const u = await save(A, P.id, R.id, current.version, Z.id, medicines.map((m, i) => ({ ...m, id: current.prescription_medicines.sort((a, b) => a.position - b.position)[i].id })));
      const again = (await readRx(A, R.id)).data;
      const list = await A.client.from('prescriptions').select('id').eq('profile_id', P.id);
      return {
        pass: /^validation/.test(n.error?.message ?? '') && /^validation/.test(u.error?.message ?? '') &&
          again.version === current.version && again.attachment_document_id === null && (list.data ?? []).length === 1,
        actual: `new: ${errorText(n.error)}; update: ${errorText(u.error)}; R version ${again.version}; prescriptions in P: ${(list.data ?? []).length}`,
      };
    });
  } else {
    results.push({ id: 'I2', who: 'Operator', action: 'mark Z deletion-pending', expected: 'run-specific confirmation', status: 'FAIL', actual: 'Operator confirmation timed out.' });
  }

  // ---------------- report
  const dir = join(here, 'results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `live-prescriptions-${runId}.md`);
  const order = ['I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'I7', 'I8'];
  results.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const lines = [
    `# Live prescription/document checks, run ${runId} (MediFamily-test)`,
    '',
    'Synthetic accounts, profiles and files only; publishable key only. Paths, tokens and e-mails are not recorded.',
    'I3-I6 together are Mohab\'s D17 (prescription link cleared, version bumped once, prescription kept).',
    '',
    '| # | Who | Action | Expected | Result | Actual |',
    '|---|---|---|---|---|---|',
    ...results.map((r) => `| ${r.id} | ${r.who} | ${r.action} | ${r.expected} | ${r.status} | ${r.actual} |`),
    '',
    `Totals: PASS ${results.filter((r) => r.status === 'PASS').length}, FAIL ${results.filter((r) => r.status === 'FAIL').length}`,
  ];
  writeFileSync(file, lines.join('\n') + '\n');
  console.log(`\nResults: ${file}`);
  process.exit(results.some((r) => r.status === 'FAIL') ? 1 : 0);
}

main().catch((error) => {
  console.error(`Live checks stopped (${error?.message ?? 'error'}). Fixtures from this run may remain in the test project.`);
  process.exit(1);
});
