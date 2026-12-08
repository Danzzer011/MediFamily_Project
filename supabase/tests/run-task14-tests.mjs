// Run only after both Task 14 migrations are approved and applied to Medifamily-test.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const REF = 'jgmalxeukuiskwjeuepp';
const TEST_URL = 'https://'+REF+'.supabase.co';
const [, , flag, projectRef, reportPath, ...extra] = process.argv;
if (flag !== '--run-synthetic' || projectRef !== REF || !reportPath || extra.length) {
  console.error('Usage after approval: node supabase/tests/run-task14-tests.mjs --run-synthetic '+REF+' <new-report-path.json>');
  process.exit(2);
}

const run = randomBytes(6).toString('hex');
const results = [];
let phase = 'configuration and preflight';
const config = {};
try {
  const lines = readFileSync(new URL('../../.env.local', import.meta.url), 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (match) config[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, '');
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
Object.assign(config, process.env);

function publishable(key) {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key ?? '')) return true;
  try {
    return JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role === 'anon';
  } catch {
    return false;
  }
}

function ok(response) {
  assert.equal(Boolean(response.error), false);
  return response.data;
}

function denied(response) {
  assert.equal(Boolean(response.error), true);
}

function stale(response) {
  assert.equal(response.error?.message, 'stale_record');
}

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, result: 'PASS' });
    console.log('PASS '+name);
  } catch {
    results.push({ name, result: 'FAIL' });
    console.log('FAIL '+name);
  }
}

const T1 = '2026-12-30T08:15:00Z';
const T2 = '2026-12-30T10:45:00Z';
const modules = [
  {
    table: 'appointments', noun: 'appointment', time: 'starts_at', ascending: true,
    create: {doctor_name: 'Synthetic doctor', starts_at: T1, location: 'Synthetic clinic', notes: null, status: 'scheduled'},
    next: {doctor_name: 'Synthetic rescheduled visit', starts_at: T2, location: null, notes: 'Synthetic notes', status: 'completed'},
    invalid: {doctor_name: '   '}, changed: {status: 'cancelled'},
  },
  {
    table: 'health_measurements', noun: 'measurement', time: 'measured_at', ascending: false,
    create: {measurement_type: 'blood_pressure', measured_at: T1, value: null, systolic: 128, diastolic: 82, unit: 'mmHg'},
    next: {measurement_type: 'blood_glucose', measured_at: T2, value: 6.1, systolic: null, diastolic: null, unit: 'mmol/L'},
    invalid: {value: 128}, changed: {value: 6.5},
    third: {measurement_type: 'weight', measured_at: T1, value: 72.4, systolic: null, diastolic: null, unit: 'kg'},
  },
];

function match(row, fields, time) {
  for (const [key, value] of Object.entries(fields)) {
    if (key === time) assert.equal(Date.parse(row[key]), Date.parse(value));
    else assert.equal(row[key], value);
  }
}

async function main() {
  const base = config.EXPO_PUBLIC_SUPABASE_URL?.replace(/\/$/, '');
  const key = config.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  assert.equal(base, TEST_URL);
  assert.ok(publishable(key));
  const client = () => createClient(base, key, {auth: {persistSession: false, autoRefreshToken: false}});
  const anon = client();
  for (const {table, noun} of modules) {
    // Distinguish grants denied from missing relations/functions before creating fixtures.
    // GET retains the PostgREST error code. HEAD returns the status without an error body.
    const probe = await anon.from(table).select('id').limit(0);
    assert.equal(probe.error?.code, '42501');
    const rpc = await anon.rpc('delete_'+noun, {['p_'+noun+'_id']: randomUUID(), p_expected_version: 1});
    assert.equal(rpc.error?.code, '42501');
  }

  phase = 'synthetic users and profiles';
  async function user(label) {
    const c = client();
    const email = 'mf-task14-'+run+'-'+label+'@example.com';
    const data = ok(await c.auth.signUp({email, password: randomBytes(24).toString('base64url')}));
    assert.ok(data.user && data.session);
    return {c, email, id: data.user.id};
  }
  const owner = await user('owner');
  const member = await user('member');
  const outsider = await user('outsider');
  async function profile(label) {
    return ok(await owner.c.from('family_profiles').insert({
      name: 'Synthetic Task 14 '+run+' '+label, date_of_birth: '1970-01-01', time_zone: 'Africa/Cairo',
    }).select('id').single()).id;
  }
  const p = await profile('P');
  const q = await profile('Q');
  const invite = async email => ok(await owner.c.rpc('invite_by_email', {p_profile_id: p, p_email: email}));
  const invitation = await invite(member.email);
  await invite(outsider.email);

  for (const spec of modules) {
    phase = spec.table+' fixture setup';
    const table = u => u.c.from(spec.table);
    const create = async (u, profileId, fields) => ok(await table(u).insert({profile_id: profileId, ...fields}).select().single());
    const query = async (u, profileId) => ok(await table(u).select().eq('profile_id', profileId).order(spec.time, {ascending: spec.ascending}));
    const get = async (u, id) => ok(await table(u).select().eq('id', id).maybeSingle());
    const args = (id, version) => ({['p_'+spec.noun+'_id']: id, p_expected_version: version});
    const update = (u, id, version, fields) => u.c.rpc('update_'+spec.noun, {
      ...args(id, version), ...Object.fromEntries(Object.entries(fields).map(([k,v])=>['p_'+k,v])),
    });
    const remove = (u, id, version) => u.c.rpc('delete_'+spec.noun, args(id, version));
    const record = await create(owner,p,spec.create);
    const other = await create(owner,q,spec.next);
    const extra = await create(owner,p,spec.third ?? spec.next);

    await test(spec.table+' owner create, ordered read and profile isolation', async () => {
      assert.equal(record.version,1);
      match(record,spec.create,spec.time);
      const list=await query(owner,p);
      assert.equal(list.length,2);
      assert.ok(list.every(row=>row.profile_id===p));
      assert.ok(spec.ascending ? Date.parse(list[0][spec.time])<=Date.parse(list[1][spec.time]) : Date.parse(list[0][spec.time])>=Date.parse(list[1][spec.time]));
      match(await get(owner,extra.id),spec.third ?? spec.next,spec.time);
      assert.deepEqual((await query(owner,q)).map(row=>row.id),[other.id]);
    });
    await test(spec.table+' pending invitation grants no read or write', async () => {
      assert.deepEqual(await query(outsider,p),[]);
      stale(await update(outsider,record.id,1,spec.next));
      stale(await remove(outsider,record.id,1));
      denied(await table(outsider).insert({profile_id:p,...spec.create}));
    });
    if (spec === modules[0]) {
      ok(await member.c.rpc('respond_to_invitation', {
        p_invitation_id: invitation.id, p_expected_version: invitation.version, p_accept: true,
      }));
    }
    await test(spec.table+' accepted member CRUD and other-profile refusal', async () => {
      assert.equal((await query(member,p)).length,2);
      assert.deepEqual(await query(member,q),[]);
      stale(await update(member,other.id,1,spec.create));
      stale(await remove(member,other.id,1));
      denied(await table(member).insert({profile_id:q,...spec.create}));
      const created=await create(member,p,spec.create);
      const updated=ok(await update(member,created.id,1,spec.next));
      assert.equal(updated.version,2);
      match(await get(owner,created.id),spec.next,spec.time);
      stale(await remove(member,created.id,1));
      ok(await remove(member,created.id,2));
      assert.equal(await get(owner,created.id),null);
    });
    await test(spec.table+' invalid values and direct writes are refused', async () => {
      denied(await table(owner).insert({profile_id:p,...spec.create,...spec.invalid}));
      denied(await table(owner).insert({profile_id:p,...spec.create,version:99}));
      denied(await table(owner).update(spec.changed).eq('id',record.id));
      denied(await table(owner).delete().eq('id',record.id));
      assert.equal((await get(owner,record.id)).version,1);
    });
    await test(spec.table+' concurrent writes accept one version and reject the stale write', async () => {
      const responses = await Promise.all([update(owner,record.id,1,spec.next),update(member,record.id,1,spec.next)]);
      assert.equal(responses.filter(r=>!r.error).length,1);
      stale(responses.find(r=>r.error));
      const current = await get(owner,record.id);
      assert.equal(current.version,2);
      match(current,spec.next,spec.time);
      stale(await remove(owner,record.id,1));
      ok(await remove(owner,record.id,2));
      assert.equal(await get(owner,record.id),null);
    });
    spec.retained = extra.id;
  }

  phase = 'revocation';
  ok(await owner.c.rpc('revoke_member',{p_profile_id:p,p_user_id:member.id}));
  for (const spec of modules) {
    await test(spec.table+' revoked member loses read and RPC write access', async () => {
      assert.deepEqual(ok(await member.c.from(spec.table).select('id').eq('profile_id',p)),[]);
      stale(await member.c.rpc('delete_'+spec.noun,{['p_'+spec.noun+'_id']:spec.retained,p_expected_version:1}));
      denied(await member.c.from(spec.table).insert({profile_id:p,...spec.create}));
      assert.ok(ok(await owner.c.from(spec.table).select('id').eq('id',spec.retained).maybeSingle()));
    });
  }
}

try {
  await main();
} catch {
  results.push({name:phase,result:'FAIL'});
  console.error('FAIL '+phase);
}
writeFileSync(reportPath, JSON.stringify({project:'Medifamily-test',run,results},null,2)+'\n',{flag:'wx'});
if (results.some(item=>item.result==='FAIL')) process.exitCode=1;
