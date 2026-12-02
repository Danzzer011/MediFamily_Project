// Integration tests for the profiles / sharing migration, run against a separate Supabase
// TEST project with ordinary accounts and the publishable key only (never the secret key).
//
//   node supabase/tests/run-integration-tests.mjs
//
// Reads EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY from .env.local.
// Needs "Confirm email" turned off in the test project (Authentication -> Sign In / Providers).
// Creates four synthetic accounts per run (A creator, B member, C invitee, D unrelated) with
// random passwords that are never printed. Results are written to supabase/tests/results/.
// Case numbers match supabase/tests/integration-test-cases.md.

import { createClient } from '@supabase/supabase-js';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, '..', '..');

// ---------------------------------------------------------------- setup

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
const emailDomain = env.TEST_EMAIL_DOMAIN || 'example.com';
if (!url || !key || url.includes('your-project-ref')) {
  console.error('Add EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY to .env.local first.');
  process.exit(1);
}

const runId = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + '-' + randomBytes(2).toString('hex');

function newClient() {
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function makeUser(label) {
  const client = newClient();
  const email = `mf-it-${runId.toLowerCase()}-${label.toLowerCase()}@${emailDomain}`;
  const password = randomBytes(18).toString('base64url');
  const { data, error } = await client.auth.signUp({ email, password });
  if (error) throw new Error(`Could not register test user ${label}: ${error.message}`);
  if (!data.session) throw new Error('No session after sign-up: turn off "Confirm email" in the test project.');
  return { label, email, id: data.user.id, client };
}

// ---------------------------------------------------------------- helpers

// Turns a Supabase error into a short code: stale_record, not_allowed, not_found,
// validation, denied (no permission), or the raw message.
function codeOf(error) {
  if (!error) return 'ok';
  const message = error.message ?? '';
  if (['stale_record', 'not_allowed', 'not_found'].includes(message)) return message;
  if (message.startsWith('validation:')) return 'validation';
  if (error.code === '42501' || /permission denied|row-level security/i.test(message)) return 'denied';
  if (error.code === '40P01' || /deadlock/i.test(message)) return 'deadlock';
  return `error: ${error.code ?? ''} ${message}`.trim();
}

async function rpc(user, fn, args) {
  const { data, error } = await (user?.client ?? user).rpc(fn, args);
  return { data, error, code: codeOf(error) };
}

async function visibleProfileIds(user) {
  const { data, error } = await user.client.from('family_profiles').select('id');
  if (error) throw new Error(`list profiles as ${user.label}: ${error.message}`);
  return data.map((row) => row.id);
}

async function readProfile(user, id) {
  const { data } = await user.client.from('family_profiles').select('*').eq('id', id).maybeSingle();
  return data;
}

async function pendingInvitation(user, profileId) {
  const { data } = await user.client
    .from('profile_invitations')
    .select('id, version, status')
    .eq('profile_id', profileId)
    .eq('recipient_user_id', user.id)
    .eq('status', 'pending')
    .maybeSingle();
  return data;
}

function tomorrow() {
  const d = new Date(Date.now() + 36 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- recording

const results = [];

async function test(id, who, action, expected, body) {
  try {
    const outcome = await body();
    results.push({ id, who, action, expected, pass: outcome.pass, actual: outcome.actual });
  } catch (error) {
    results.push({ id, who, action, expected, pass: false, actual: `test crashed: ${error.message}` });
  }
  const last = results[results.length - 1];
  console.log(`${last.pass ? 'PASS' : 'FAIL'}  #${id}  ${who}: ${action}  ->  ${last.actual}`);
}

const expectCode = (actual, wanted) => ({ pass: actual === wanted, actual });

// ---------------------------------------------------------------- run

async function main() {
  console.log(`MediFamily integration tests, run ${runId}`);
  console.log(`Project: ${new URL(url).host}\n`);

  const A = await makeUser('A');
  const B = await makeUser('B');
  const C = await makeUser('C');
  const D = await makeUser('D');
  const anon = newClient();

  // A creates P and invites B and C; B accepts.
  const created = await A.client
    .from('family_profiles')
    .insert({ name: 'Test Person', date_of_birth: '1980-01-01', time_zone: 'Africa/Cairo' })
    .select('*')
    .single();
  if (created.error) throw new Error(`setup: create profile failed: ${created.error.message}`);
  const P = created.data.id;
  let version = created.data.version;

  for (const user of [B, C]) {
    const invite = await rpc(A, 'invite_by_email', { p_profile_id: P, p_email: user.email });
    if (invite.error) throw new Error(`setup: invite ${user.label} failed: ${invite.code}`);
  }
  const bInvite = await pendingInvitation(B, P);
  const bAccept = await rpc(B, 'respond_to_invitation', { p_invitation_id: bInvite.id, p_expected_version: bInvite.version, p_accept: true });
  if (bAccept.error) throw new Error(`setup: B accept failed: ${bAccept.code}`);

  await test(1, 'A', 'List profiles', 'P listed as creator', async () => {
    const row = await readProfile(A, P);
    return { pass: row?.creator_id === A.id, actual: row ? `listed, creator ${row.creator_id === A.id ? 'A' : 'other'}` : 'not listed' };
  });

  await test(2, 'B', 'List profiles', 'P listed, not creator', async () => {
    const row = await readProfile(B, P);
    return { pass: !!row && row.creator_id !== B.id, actual: row ? 'listed, not creator' : 'not listed' };
  });

  await test(3, 'C', 'List profiles; read invitations', 'P hidden; one pending invitation', async () => {
    const ids = await visibleProfileIds(C);
    const invitation = await pendingInvitation(C, P);
    return { pass: !ids.includes(P) && !!invitation, actual: `P ${ids.includes(P) ? 'visible' : 'hidden'}, invitation ${invitation ? 'pending' : 'missing'}` };
  });

  await test(4, 'D', 'List profiles; read P by id', 'Nothing returned', async () => {
    const ids = await visibleProfileIds(D);
    const row = await readProfile(D, P);
    return { pass: !ids.includes(P) && !row, actual: ids.includes(P) || row ? 'P visible' : 'nothing returned' };
  });

  await test(5, 'Unauthenticated', 'Select the three tables', 'Denied or empty', async () => {
    const outcomes = [];
    for (const table of ['family_profiles', 'profile_members', 'profile_invitations']) {
      const { data, error } = await anon.from(table).select('*').limit(5);
      outcomes.push(error ? codeOf(error) : `${data.length} rows`);
    }
    return { pass: outcomes.every((o) => o === 'denied' || o === '0 rows'), actual: outcomes.join(', ') };
  });

  await test(6, 'Unauthenticated', 'Call update_profile_basic, invite_by_email, list_profile_members', 'Denied', async () => {
    const outcomes = [
      (await rpc(anon, 'update_profile_basic', { p_profile_id: P, p_expected_version: version, p_name: 'X', p_date_of_birth: '1980-01-01' })).code,
      (await rpc(anon, 'invite_by_email', { p_profile_id: P, p_email: D.email })).code,
      (await rpc(anon, 'list_profile_members', { p_profile_id: P })).code,
    ];
    return { pass: outcomes.every((o) => o !== 'ok'), actual: outcomes.join(', ') };
  });

  await test(7, 'A', 'Edit name with current version', 'Saved, version + 1', async () => {
    const r = await rpc(A, 'update_profile_basic', { p_profile_id: P, p_expected_version: version, p_name: 'Test Person Edited', p_date_of_birth: '1980-01-01' });
    const ok = r.code === 'ok' && r.data?.version === version + 1;
    if (r.data?.version) version = r.data.version;
    return { pass: ok, actual: r.code === 'ok' ? `saved, version ${r.data.version}` : r.code };
  });

  await test(8, 'B', 'Edit health information with current version', 'Saved; A sees it', async () => {
    const r = await rpc(B, 'update_profile_health', {
      p_profile_id: P, p_expected_version: version, p_blood_type: 'O+', p_allergies: 'Penicillin',
      p_medical_conditions: '', p_past_surgeries: null, p_emergency_contacts: [{ name: 'Mona Hassan', phone: '+20 100 555 0101' }],
    });
    if (r.data?.version) version = r.data.version;
    const seenByA = await readProfile(A, P);
    const pass = r.code === 'ok' && seenByA?.allergies === 'Penicillin' && seenByA?.medical_conditions === null;
    return { pass, actual: r.code === 'ok' ? `saved, version ${version}; A sees allergies "${seenByA?.allergies}", blank conditions -> ${seenByA?.medical_conditions}` : r.code };
  });

  await test(9, 'B', 'Edit with an old version', 'stale_record', async () =>
    expectCode((await rpc(B, 'update_profile_basic', { p_profile_id: P, p_expected_version: version - 1, p_name: 'Old', p_date_of_birth: '1980-01-01' })).code, 'stale_record'));

  await test(10, 'A', 'Edit with version null, 0, -1', 'validation each; nothing saved', async () => {
    const codes = [];
    for (const v of [null, 0, -1]) {
      codes.push((await rpc(A, 'update_profile_basic', { p_profile_id: P, p_expected_version: v, p_name: 'Bad', p_date_of_birth: '1980-01-01' })).code);
    }
    const row = await readProfile(A, P);
    return { pass: codes.every((c) => c === 'validation') && row.version === version, actual: `${codes.join(', ')}; version still ${row.version}` };
  });

  await test(11, 'C, D', 'Edit P (basic and health)', 'not_found each', async () => {
    const codes = [];
    for (const user of [C, D]) {
      codes.push((await rpc(user, 'update_profile_basic', { p_profile_id: P, p_expected_version: version, p_name: 'Hack', p_date_of_birth: '1980-01-01' })).code);
      codes.push((await rpc(user, 'update_profile_health', { p_profile_id: P, p_expected_version: version, p_blood_type: null, p_allergies: 'x', p_medical_conditions: null, p_past_surgeries: null, p_emergency_contacts: [] })).code);
    }
    return { pass: codes.every((c) => c === 'not_found'), actual: codes.join(', ') };
  });

  await test(12, 'A, B', 'Direct UPDATE on family_profiles', 'Denied; nothing changed', async () => {
    const codes = [];
    for (const user of [A, B]) {
      const { error } = await user.client.from('family_profiles').update({ name: 'Direct' }).eq('id', P).select('id');
      codes.push(codeOf(error));
    }
    const row = await readProfile(A, P);
    return { pass: codes.every((c) => c === 'denied') && row.name !== 'Direct', actual: `${codes.join(', ')}; name "${row.name}"` };
  });

  await test(13, 'A, B', 'Direct DELETE on family_profiles', 'Denied; P still exists', async () => {
    const codes = [];
    for (const user of [A, B]) {
      const { error } = await user.client.from('family_profiles').delete().eq('id', P).select('id');
      codes.push(codeOf(error));
    }
    const row = await readProfile(A, P);
    return { pass: codes.every((c) => c === 'denied') && !!row, actual: `${codes.join(', ')}; P ${row ? 'exists' : 'GONE'}` };
  });

  await test(14, 'A, B', 'Direct insert/update/delete on profile_invitations', 'Denied each', async () => {
    const codes = [];
    for (const user of [A, B]) {
      codes.push(codeOf((await user.client.from('profile_invitations').insert({ profile_id: P, recipient_user_id: D.id, recipient_email: D.email, profile_name: 'x', inviter_email: 'x' })).error));
      codes.push(codeOf((await user.client.from('profile_invitations').update({ status: 'accepted' }).eq('profile_id', P).select('id')).error));
      codes.push(codeOf((await user.client.from('profile_invitations').delete().eq('profile_id', P).select('id')).error));
    }
    return { pass: codes.every((c) => c === 'denied'), actual: codes.join(', ') };
  });

  await test(15, 'B', 'Direct insert into profile_members for D', 'Denied', async () =>
    expectCode(codeOf((await B.client.from('profile_members').insert({ profile_id: P, user_id: D.id })).error), 'denied'));

  await test(16, 'A', 'Insert profile with creator B, version 9, deletion_pending true', 'Creator A, version 1, not pending', async () => {
    const { data, error } = await A.client
      .from('family_profiles')
      .insert({ name: 'Forged', date_of_birth: '1990-01-01', time_zone: 'UTC', creator_id: B.id, version: 9, deletion_pending: true })
      .select('*')
      .single();
    if (error) return { pass: false, actual: codeOf(error) };
    const pass = data.creator_id === A.id && data.version === 1 && data.deletion_pending === false;
    return { pass, actual: `creator ${data.creator_id === A.id ? 'A' : 'B'}, version ${data.version}, pending ${data.deletion_pending}` };
  });

  await test(17, 'A', 'Create profile with time zone Not/AZone', 'validation', async () =>
    expectCode(codeOf((await A.client.from('family_profiles').insert({ name: 'TZ', date_of_birth: '1990-01-01', time_zone: 'Not/AZone' }).select('id')).error), 'validation'));

  await test(18, 'A', 'Contact with empty phone; date of birth tomorrow', 'validation both', async () => {
    const contact = (await rpc(A, 'update_profile_health', { p_profile_id: P, p_expected_version: version, p_blood_type: null, p_allergies: null, p_medical_conditions: null, p_past_surgeries: null, p_emergency_contacts: [{ name: 'X', phone: '' }] })).code;
    const dob = (await rpc(A, 'update_profile_basic', { p_profile_id: P, p_expected_version: version, p_name: 'Test Person Edited', p_date_of_birth: tomorrow() })).code;
    return { pass: contact === 'validation' && dob === 'validation', actual: `${contact}, ${dob}` };
  });

  await test(19, 'A', 'Invite member B, pending C, self, unknown email', 'validation each', async () => {
    const codes = [];
    for (const email of [B.email, C.email, A.email, `nobody-${runId}@${emailDomain}`]) {
      codes.push((await rpc(A, 'invite_by_email', { p_profile_id: P, p_email: email })).code);
    }
    return { pass: codes.every((c) => c === 'validation'), actual: codes.join(', ') };
  });

  const cInvite = await pendingInvitation(C, P);

  await test(20, 'B', "Invite D; cancel C's invitation", 'not_allowed; not_found', async () => {
    const invite = (await rpc(B, 'invite_by_email', { p_profile_id: P, p_email: D.email })).code;
    const cancel = (await rpc(B, 'cancel_invitation', { p_invitation_id: cInvite.id, p_expected_version: cInvite.version })).code;
    return { pass: invite === 'not_allowed' && cancel === 'not_found', actual: `${invite}, ${cancel}` };
  });

  await test(21, 'D', "Accept and cancel C's invitation", 'not_found both', async () => {
    const accept = (await rpc(D, 'respond_to_invitation', { p_invitation_id: cInvite.id, p_expected_version: cInvite.version, p_accept: true })).code;
    const cancel = (await rpc(D, 'cancel_invitation', { p_invitation_id: cInvite.id, p_expected_version: cInvite.version })).code;
    return { pass: accept === 'not_found' && cancel === 'not_found', actual: `${accept}, ${cancel}` };
  });

  await test(22, 'C', 'Accept with wrong version, then null', 'stale_record; validation', async () => {
    const wrong = (await rpc(C, 'respond_to_invitation', { p_invitation_id: cInvite.id, p_expected_version: cInvite.version + 1, p_accept: true })).code;
    const empty = (await rpc(C, 'respond_to_invitation', { p_invitation_id: cInvite.id, p_expected_version: null, p_accept: true })).code;
    return { pass: wrong === 'stale_record' && empty === 'validation', actual: `${wrong}, ${empty}` };
  });

  await test(23, 'C', 'Accept with current version', 'Member of the same P; no copy', async () => {
    const before = (await visibleProfileIds(A)).length;
    const r = await rpc(C, 'respond_to_invitation', { p_invitation_id: cInvite.id, p_expected_version: cInvite.version, p_accept: true });
    const cIds = await visibleProfileIds(C);
    const after = (await visibleProfileIds(A)).length;
    const pass = r.code === 'ok' && cIds.length === 1 && cIds[0] === P && before === after;
    return { pass, actual: `${r.code}; C sees ${cIds.length} profile(s), same id: ${cIds[0] === P}; A's count ${before} -> ${after}` };
  });

  await test(24, 'A', 'Revoke B (revoke_member)', 'B loses all access to P', async () => {
    const r = await rpc(A, 'revoke_member', { p_profile_id: P, p_user_id: B.id });
    const bIds = await visibleProfileIds(B);
    const members = (await rpc(B, 'list_profile_members', { p_profile_id: P })).code;
    const pass = r.code === 'ok' && !bIds.includes(P) && members === 'not_found';
    return { pass, actual: `${r.code}; B sees P: ${bIds.includes(P)}; B list members: ${members}` };
  });

  await test(25, 'B (revoked)', 'Edit P with current version', 'not_found', async () =>
    expectCode((await rpc(B, 'update_profile_basic', { p_profile_id: P, p_expected_version: version, p_name: 'Revoked', p_date_of_birth: '1980-01-01' })).code, 'not_found'));

  await test(26, 'C', 'Leave P (leave_profile)', 'C loses access; P unchanged for A', async () => {
    const before = await readProfile(A, P);
    const r = await rpc(C, 'leave_profile', { p_profile_id: P });
    const cIds = await visibleProfileIds(C);
    const after = await readProfile(A, P);
    const pass = r.code === 'ok' && !cIds.includes(P) && after?.version === before.version;
    return { pass, actual: `${r.code}; C sees P: ${cIds.includes(P)}; A's P version ${before.version} -> ${after?.version}` };
  });

  await test(27, 'A', 'Leave own profile (leave_profile)', 'not_allowed; A keeps access', async () => {
    const r = await rpc(A, 'leave_profile', { p_profile_id: P });
    const still = await readProfile(A, P);
    return { pass: r.code === 'not_allowed' && !!still, actual: `${r.code}; A has P: ${!!still}` };
  });

  // B is re-invited and accepts for the deletion cases.
  await rpc(A, 'invite_by_email', { p_profile_id: P, p_email: B.email });
  const bAgain = await pendingInvitation(B, P);
  await rpc(B, 'respond_to_invitation', { p_invitation_id: bAgain.id, p_expected_version: bAgain.version, p_accept: true });

  await test(37, 'A, B', 'Direct DELETE on profile_members (revoke / leave without the functions)', 'Denied both; B still a member', async () => {
    const aCode = codeOf((await A.client.from('profile_members').delete().eq('profile_id', P).eq('user_id', B.id).select('user_id')).error);
    const bCode = codeOf((await B.client.from('profile_members').delete().eq('profile_id', P).eq('user_id', B.id).select('user_id')).error);
    const bStill = (await visibleProfileIds(B)).includes(P);
    return { pass: aCode === 'denied' && bCode === 'denied' && bStill, actual: `${aCode}, ${bCode}; B still has P: ${bStill}` };
  });

  await test(38, 'B (member)', 'revoke_member on D and on A', 'not_allowed both', async () => {
    const onD = (await rpc(B, 'revoke_member', { p_profile_id: P, p_user_id: D.id })).code;
    const onA = (await rpc(B, 'revoke_member', { p_profile_id: P, p_user_id: A.id })).code;
    return { pass: onD === 'not_allowed' && onA === 'not_allowed', actual: `${onD}, ${onA}` };
  });

  await test(39, 'D, A', 'leave_profile / revoke_member on a profile without access or that does not exist', 'not_found each', async () => {
    const missing = randomUUID();
    const codes = [
      (await rpc(D, 'leave_profile', { p_profile_id: P })).code,
      (await rpc(D, 'revoke_member', { p_profile_id: P, p_user_id: B.id })).code,
      (await rpc(A, 'leave_profile', { p_profile_id: missing })).code,
      (await rpc(A, 'revoke_member', { p_profile_id: missing, p_user_id: B.id })).code,
    ];
    return { pass: codes.every((c) => c === 'not_found'), actual: codes.join(', ') };
  });

  await test(40, 'A', 'revoke_member on C (already left), on A, with no user', 'stale_record; validation; validation', async () => {
    const left = (await rpc(A, 'revoke_member', { p_profile_id: P, p_user_id: C.id })).code;
    const self = (await rpc(A, 'revoke_member', { p_profile_id: P, p_user_id: A.id })).code;
    const none = (await rpc(A, 'revoke_member', { p_profile_id: P, p_user_id: null })).code;
    const still = await readProfile(A, P);
    return { pass: left === 'stale_record' && self === 'validation' && none === 'validation' && !!still, actual: `${left}, ${self}, ${none}; A has P: ${!!still}` };
  });

  await test(28, 'B (member)', 'request_profile_deletion', 'not_allowed; P unchanged', async () => {
    const code = (await rpc(B, 'request_profile_deletion', { p_profile_id: P, p_expected_version: version })).code;
    const row = await readProfile(A, P);
    return { pass: code === 'not_allowed' && !!row && !row.deletion_pending, actual: `${code}; P still visible: ${!!row}` };
  });

  await test(29, 'A', 'request_profile_deletion with old version, then null', 'stale_record; validation', async () => {
    const old = (await rpc(A, 'request_profile_deletion', { p_profile_id: P, p_expected_version: version - 1 })).code;
    const empty = (await rpc(A, 'request_profile_deletion', { p_profile_id: P, p_expected_version: null })).code;
    return { pass: old === 'stale_record' && empty === 'validation', actual: `${old}, ${empty}` };
  });

  // ---- review round 3, point 1: no profile discovery
  await test(33, 'D', 'Probe P and a random id with the access helpers', 'Same "false" answer for both', async () => {
    const answers = [];
    for (const id of [P, randomUUID()]) {
      for (const fn of ['is_invited_profile_active', 'has_profile_access', 'is_profile_creator', 'is_profile_member']) {
        const r = await rpc(D, fn, { p_profile_id: id });
        answers.push(r.error ? r.code : String(r.data));
      }
    }
    const removed = (await rpc(D, 'is_profile_active', { p_profile_id: P })).code;
    const pass = answers.every((a) => a === 'false') && removed !== 'ok';
    return { pass, actual: `${answers.join(',')}; is_profile_active: ${removed === 'ok' ? 'STILL EXISTS' : 'removed'}` };
  });

  // ---- review round 3, point 3: server contact rules match the app's
  await test(34, 'A', 'Emergency contact cases shared with the app tests', 'Server accepts exactly the valid ones', async () => {
    const cases = JSON.parse(readFileSync(join(here, 'emergency-contact-cases.json'), 'utf8'));
    const mismatches = [];
    for (const c of cases) {
      const r = await rpc(A, 'update_profile_health', {
        p_profile_id: P, p_expected_version: version, p_blood_type: null, p_allergies: null,
        p_medical_conditions: null, p_past_surgeries: null, p_emergency_contacts: [{ name: c.name, phone: c.phone }],
      });
      if (r.data?.version) version = r.data.version;
      const accepted = r.code === 'ok';
      if (accepted !== c.valid) mismatches.push(`"${c.name}"/"${c.phone}" server ${accepted ? 'accepted' : r.code}`);
    }
    return { pass: mismatches.length === 0, actual: mismatches.length === 0 ? `${cases.length}/${cases.length} agree` : mismatches.join('; ') };
  });

  await test(35, 'A', 'Contacts with wrong JSON types or extra fields', 'validation each', async () => {
    const bad = [
      [{ name: 'Mona', phone: 1001234567 }],
      [{ name: 42, phone: '+20 100 555 0101' }],
      [{ name: 'Mona', phone: '+20 100 555 0101', note: 'x' }],
      ['Mona +20 100 555 0101'],
      [{ name: 'Mona' }],
    ];
    const codes = [];
    for (const contacts of bad) {
      codes.push((await rpc(A, 'update_profile_health', {
        p_profile_id: P, p_expected_version: version, p_blood_type: null, p_allergies: null,
        p_medical_conditions: null, p_past_surgeries: null, p_emergency_contacts: contacts,
      })).code);
    }
    return { pass: codes.every((c) => c === 'validation'), actual: codes.join(', ') };
  });

  // ---- review round 3, point 2: accept and delete at the same time never deadlock
  await test(36, 'A + C', '5 rounds of simultaneous accept and delete on fresh profiles', 'No deadlock; whichever commits first, C has no access once deletion is done', async () => {
    const notes = [];
    let pass = true;
    for (let round = 1; round <= 5; round++) {
      const q = await A.client.from('family_profiles').insert({ name: `Race ${round}`, date_of_birth: '1990-01-01', time_zone: 'UTC' }).select('id, version').single();
      await rpc(A, 'invite_by_email', { p_profile_id: q.data.id, p_email: C.email });
      const inv = await pendingInvitation(C, q.data.id);
      const [accept, del] = await Promise.all([
        rpc(C, 'respond_to_invitation', { p_invitation_id: inv.id, p_expected_version: inv.version, p_accept: true }),
        rpc(A, 'request_profile_deletion', { p_profile_id: q.data.id, p_expected_version: q.data.version }),
      ]);
      const cSees = (await visibleProfileIds(C)).includes(q.data.id);
      const deadlock = accept.code === 'deadlock' || del.code === 'deadlock';
      if (deadlock || cSees) pass = false;
      // Which one committed first follows from the outcomes: an accept that succeeds must have
      // committed before the deletion (access was granted, then removed by it); if the deletion
      // committed first, the accept is rejected (invitation cancelled / profile pending).
      let order = 'unclear';
      if (accept.code === 'ok' && del.code === 'ok') order = 'accept-before-delete (access granted, then removed)';
      else if (del.code === 'ok' && accept.code !== 'ok') order = `delete-before-accept (accept rejected: ${accept.code})`;
      if (order === 'unclear') pass = false;
      notes.push(`r${round}: ${order}, deadlock ${deadlock}, C has access after both ${cSees}`);
    }
    return { pass, actual: notes.join(' | ') };
  });

  // D gets a pending invitation so case 30 can check it is cancelled.
  await rpc(A, 'invite_by_email', { p_profile_id: P, p_email: D.email });
  const dInvite = await pendingInvitation(D, P);

  await test(30, 'A', 'request_profile_deletion with current version', 'P hidden for A and B; pending invitations cancelled', async () => {
    const current = await readProfile(A, P);
    const r = await rpc(A, 'request_profile_deletion', { p_profile_id: P, p_expected_version: current.version });
    const aSees = (await visibleProfileIds(A)).includes(P);
    const bSees = (await visibleProfileIds(B)).includes(P);
    const dPending = await pendingInvitation(D, P);
    const pass = r.code === 'ok' && !aSees && !bSees && !dPending;
    return { pass, actual: `${r.code}; A sees ${aSees}, B sees ${bSees}, D's invitation ${dPending ? 'still pending' : 'gone'}` };
  });

  await test(31, 'A, B, C, D', 'After deletion: read, edit, list members, invite, accept', 'not_found / hidden every time', async () => {
    const outcomes = [];
    for (const user of [A, B, C]) {
      outcomes.push(`${user.label} read ${(await readProfile(user, P)) ? 'VISIBLE' : 'hidden'}`);
      outcomes.push(`${user.label} edit ${(await rpc(user, 'update_profile_basic', { p_profile_id: P, p_expected_version: 99, p_name: 'Gone', p_date_of_birth: '1980-01-01' })).code}`);
      outcomes.push(`${user.label} members ${(await rpc(user, 'list_profile_members', { p_profile_id: P })).code}`);
    }
    outcomes.push(`A invite ${(await rpc(A, 'invite_by_email', { p_profile_id: P, p_email: D.email })).code}`);
    outcomes.push(`D accept ${(await rpc(D, 'respond_to_invitation', { p_invitation_id: dInvite.id, p_expected_version: dInvite.version, p_accept: true })).code}`);
    // a profile pending deletion answers not_found everywhere, also for the cancelled invitation
    const pass = outcomes.every((o) => o.endsWith('hidden') || o.endsWith('not_found'));
    return { pass, actual: outcomes.join(', ') };
  });

  await test(41, 'B, A', 'After deletion: leave_profile and revoke_member', 'not_found both', async () => {
    const leave = (await rpc(B, 'leave_profile', { p_profile_id: P })).code;
    const revoke = (await rpc(A, 'revoke_member', { p_profile_id: P, p_user_id: B.id })).code;
    return { pass: leave === 'not_found' && revoke === 'not_found', actual: `${leave}, ${revoke}` };
  });

  results.push({
    id: 32, who: 'Admin (dashboard)', action: 'Delete account A while A still created profiles',
    expected: 'Blocked by on delete restrict', pass: null,
    actual: 'MANUAL: needs the dashboard (admin). Not run by this script.',
  });
  console.log('SKIP  #32  Admin: delete account A  ->  manual check in the dashboard');
}

// ---------------------------------------------------------------- report

function writeReport(fatal) {
  results.sort((a, b) => a.id - b.id);
  const passed = results.filter((r) => r.pass === true).length;
  const failed = results.filter((r) => r.pass === false).length;
  const manual = results.filter((r) => r.pass === null).length;
  const lines = [
    `# Integration test results - run ${runId}`,
    '',
    "Test project: the team's private test project (URL shared privately). Synthetic accounts only; no passwords or tokens recorded.",
    '',
    fatal ? `**Run stopped early:** ${fatal}\n` : '',
    `**${passed} passed, ${failed} failed, ${manual} manual**`,
    '',
    '| # | Who | Action | Expected | Result | Actual |',
    '|---|-----|--------|----------|--------|--------|',
    ...results.map((r) => `| ${r.id} | ${r.who} | ${r.action} | ${r.expected} | ${r.pass === null ? 'MANUAL' : r.pass ? 'PASS' : 'FAIL'} | ${String(r.actual).replace(/\|/g, '/')} |`),
    '',
  ];
  const dir = join(here, 'results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `integration-${runId}.md`);
  writeFileSync(file, lines.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed, ${manual} manual. Report: ${file}`);
  return failed;
}

main()
  .then(() => process.exit(writeReport() > 0 ? 1 : 0))
  .catch((error) => {
    console.error(`\nStopped: ${error.message}`);
    writeReport(error.message);
    process.exit(1);
  });
