// LOCAL emulation of the medication migration on PostgreSQL 17 (PGlite, WebAssembly).
// NOT Supabase: auth.uid(), the anon/authenticated roles and Supabase's default grants are
// stand-ins. It runs Daniel's two migrations + 20261208120000_medications_and_stock.sql and then
// the permission / version / validation scenarios as real non-superuser roles under RLS.
//
//   node run-local-medication-db-tests.mjs <path-to-repo>
import { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const repo = process.argv[2];
if (!repo) throw new Error('usage: node run-local-medication-db-tests.mjs <repo>');
const migrations = [
  'supabase/migrations/20261202000000_profiles_and_sharing.sql',
  'supabase/migrations/20261202000100_shared_helpers_and_membership_rpcs.sql',
  'supabase/migrations/20261208120000_medications_and_stock.sql',
];

const db = new PGlite();

// ---- Supabase stand-ins (roles, auth schema, default privileges like a Supabase project) ----
await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key, email text unique);
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  grant usage on schema public to anon, authenticated;
  -- Supabase grants table/function access to anon and authenticated by default; migrations revoke.
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
  alter default privileges in schema public grant all on sequences to anon, authenticated;
`);
for (const file of migrations) {
  await db.exec(readFileSync(join(repo, file), 'utf8'));
  console.log(`applied ${file}`);
}

// ---- helpers ----
const users = {};
for (const label of ['A', 'B', 'C', 'D', 'E']) {
  users[label] = { id: randomUUID(), email: `${label.toLowerCase()}@example.test` };
  await db.query('insert into auth.users (id, email) values ($1, $2)', [users[label].id, users[label].email]);
}

async function as(label, sql, params = []) {
  // one transaction per call, like one API request: role + JWT subject are request-local
  const who = label === 'anon' ? null : users[label].id;
  try {
    return await db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who ?? '']);
      await tx.exec(`set local role ${label === 'anon' ? 'anon' : 'authenticated'}`);
      const result = await tx.query(sql, params);
      return { ok: true, rows: result.rows };
    });
  } catch (error) {
    return { ok: false, code: error.code, message: error.message };
  }
}

// same short codes as Daniel's runner
function codeOf(r) {
  if (r.ok) return 'ok';
  if (['stale_record', 'not_allowed', 'not_found'].includes(r.message)) return r.message;
  if (r.message.startsWith('validation:')) return 'validation';
  if (r.code === '42501') return 'denied';
  if (r.code === '23514') return 'check_violation';
  return `error ${r.code} ${r.message}`;
}

const results = [];
function record(id, who, action, expected, actual) {
  const pass = actual === expected;
  results.push({ id, who, action, expected, actual, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  #${id} ${who}: ${action} -> ${actual}${pass ? '' : ` (expected ${expected})`}`);
}

const upd = `select * from public.update_medication($1, $2, $3, $4, $5, $6::time[], $7::date, $8::date)`;
const stock = `select * from public.update_medication_stock($1, $2, $3, $4, $5, $6)`;
const del = `select public.delete_medication($1, $2, $3)`;
const ins = `insert into public.medications (profile_id, name, dosage_instructions, reminder_times, treatment_start, treatment_end)
             values ($1, $2, $3, $4::time[], $5::date, $6::date) returning *`;

// ---- setup: A creates profile P; B accepted member; C pending invitee; D outsider; E revoked ----
const P = (await as('A', `insert into public.family_profiles (name, date_of_birth, time_zone) values ('Synthetic Parent', '1960-01-01', 'Africa/Cairo') returning id`)).rows[0].id;
for (const label of ['B', 'C', 'E']) {
  const r = await as('A', `select public.invite_by_email($1, $2)`, [P, users[label].email]);
  if (!r.ok) throw new Error(`invite ${label}: ${r.message}`);
}
async function respond(label, accept) {
  const inv = (await as(label, `select id, version from public.profile_invitations where recipient_user_id = auth.uid() and status = 'pending'`)).rows[0];
  return as(label, `select public.respond_to_invitation($1, $2, $3)`, [inv.id, inv.version, accept]);
}
await respond('B', true);
await respond('E', true);
await as('A', `select public.revoke_member($1, $2)`, [P, users.E.id]);

// ---- 1. persistence and server-managed fields ----
let r = await as('A', ins.replace('reminder_times, treatment_start', 'version, reminder_times, treatment_start').replace('values ($1, $2, $3,', 'values ($1, $2, $3, 9,'),
  [P, '  Synthetic Med A  ', ' 1 tablet ', '{20:00,08:00}', '2026-11-01', null]);
const medA = r.rows?.[0];
record(1, 'A creator', 'insert medication (app sends version 9, untrimmed text, unsorted times)', 'ok', codeOf(r));
record(2, 'database', 'version starts at 1 (app value ignored)', 'true', String(medA?.version === 1));
record(3, 'database', 'name/dosage trimmed, reminder times sorted', 'true',
  String(medA?.name === 'Synthetic Med A' && medA?.dosage_instructions === '1 tablet' && JSON.stringify(medA?.reminder_times) === JSON.stringify(['08:00:00', '20:00:00'])));
record(4, 'database', 'stock starts as not recorded (all null, not 0)', 'true',
  String(medA?.remaining_quantity === null && medA?.stock_unit === null && medA?.refill_threshold === null));
r = await as('A', `select id, name from public.medications where id = $1`, [medA.id]);
record(5, 'A creator', 'read the saved medication back', '1', String(r.rows?.length));

// ---- 2. access control ----
r = await as('B', ins, [P, 'Synthetic Med B', '2 tablets', '{09:00}', '2026-11-01', '2026-12-31']);
const medB = r.rows?.[0];
record(6, 'B member', 'insert medication', 'ok', codeOf(r));
r = await as('B', `select count(*)::int as n from public.medications where profile_id = $1`, [P]);
record(7, 'B member', 'reads both medications of the shared profile', '2', String(r.rows?.[0].n));
r = await as('C', `select count(*)::int as n from public.medications where profile_id = $1`, [P]);
record(8, 'C pending invitee', 'reads medications', '0', String(r.rows?.[0].n));
r = await as('C', ins, [P, 'Sneaky', 'x', '{08:00}', '2026-11-01', null]);
record(9, 'C pending invitee', 'insert medication', 'denied', codeOf(r));
r = await as('D', `select count(*)::int as n from public.medications`);
record(10, 'D outsider', 'reads any medication', '0', String(r.rows?.[0].n));
r = await as('D', ins, [P, 'Sneaky', 'x', '{08:00}', '2026-11-01', null]);
record(11, 'D outsider', 'insert medication', 'denied', codeOf(r));
r = await as('D', upd, [P, medA.id, 1, 'Hacked', 'x', '{08:00}', '2026-11-01', null]);
record(12, 'D outsider', 'update_medication', 'not_found', codeOf(r));
r = await as('D', stock, [P, medA.id, 1, 0, 'tablets', 0]);
record(13, 'D outsider', 'update_medication_stock', 'not_found', codeOf(r));
r = await as('D', del, [P, medA.id, 1]);
record(14, 'D outsider', 'delete_medication', 'not_found', codeOf(r));
r = await as('E', `select count(*)::int as n from public.medications where profile_id = $1`, [P]);
record(15, 'E revoked member', 'reads medications', '0', String(r.rows?.[0].n));
r = await as('E', stock, [P, medA.id, 1, 5, 'tablets', 1]);
record(16, 'E revoked member', 'update_medication_stock', 'not_found', codeOf(r));
r = await as('anon', `select count(*)::int as n from public.medications`);
record(17, 'anon', 'reads medications', 'denied', codeOf(r));
r = await as('anon', upd, [P, medA.id, 1, 'x', 'x', '{08:00}', '2026-11-01', null]);
record(18, 'anon', 'calls update_medication', 'denied', codeOf(r));

// ---- 3. direct write restrictions ----
r = await as('A', `update public.medications set name = 'Direct' where id = $1`, [medA.id]);
record(19, 'A creator', 'direct UPDATE on medications', 'denied', codeOf(r));
r = await as('A', `delete from public.medications where id = $1`, [medA.id]);
record(20, 'A creator', 'direct DELETE on medications', 'denied', codeOf(r));
r = await as('A', `select public.lock_medication_for_change($1, $2, 1)`, [P, medA.id]);
record(21, 'A creator', 'call internal lock_medication_for_change', 'denied', codeOf(r));

// ---- 4. versions and stale writes ----
r = await as('A', upd, [P, medA.id, 1, 'Synthetic Med A XR', '1 tablet', '{08:00,20:00}', '2026-11-01', null]);
record(22, 'A creator', 'update_medication with current version 1', 'ok', codeOf(r));
record(23, 'database', 'version raised to 2 by the server', '2', String(r.rows?.[0]?.version));
r = await as('B', upd, [P, medA.id, 1, 'Stale edit', '1 tablet', '{08:00}', '2026-11-01', null]);
record(24, 'B member', 'update_medication with old version 1', 'stale_record', codeOf(r));
r = await as('A', `select name from public.medications where id = $1`, [medA.id]);
record(25, 'database', 'stale edit did not overwrite', 'Synthetic Med A XR', r.rows?.[0]?.name);
r = await as('B', stock, [P, medA.id, 1, 3, 'tablets', 1]);
record(26, 'B member', 'update_medication_stock with old version', 'stale_record', codeOf(r));

// ---- 5. stock persistence and invalid stock ----
r = await as('B', stock, [P, medA.id, 2, 12.5, ' tablets ', 14]);
record(27, 'B member', 'record stock 12.5 tablets, threshold 14', 'ok', codeOf(r));
const afterStock = r.rows?.[0];
record(28, 'database', 'stock saved (unit trimmed), version 3', 'true',
  String(Number(afterStock?.remaining_quantity) === 12.5 && afterStock?.stock_unit === 'tablets' && Number(afterStock?.refill_threshold) === 14 && afterStock?.version === 3));
for (const [id, label, args] of [
  [29, 'negative quantity', [-1, 'tablets', 2]],
  [30, 'only quantity (unit and threshold blank)', [5, null, null]],
  [31, '3 decimals', [1.255, 'mL', 1]],
  [32, 'half a capsule', [1.5, 'capsules', 1]],
  [33, 'above 100000', [100001, 'mL', 1]],
]) {
  r = await as('A', stock, [P, medA.id, 3, ...args]);
  record(id, 'A creator', `update_medication_stock ${label}`, 'validation', codeOf(r));
}
r = await as('A', stock, [P, medA.id, 3, null, null, null]);
record(34, 'A creator', 'clear stock (all null = not recorded)', 'ok', codeOf(r));
record(35, 'database', 'cleared stock is null, not 0', 'true', String(r.rows?.[0]?.remaining_quantity === null && r.rows?.[0]?.stock_unit === null));

// ---- 6. invalid schedules (function messages and table checks) ----
r = await as('A', upd, [P, medA.id, 4, 'Med', 'x', '{08:00,08:00}', '2026-11-01', null]);
record(36, 'A creator', 'update_medication with duplicate times', 'validation', codeOf(r));
r = await as('A', upd, [P, medA.id, 4, 'Med', 'x', '{08:00}', '2026-11-10', '2026-11-09']);
record(37, 'A creator', 'update_medication with end before start', 'validation', codeOf(r));
r = await as('A', upd, [P, medA.id, 4, '   ', 'x', '{08:00}', '2026-11-01', null]);
record(38, 'A creator', 'update_medication with blank name', 'validation', codeOf(r));
r = await as('A', upd, [P, medA.id, 0, 'Med', 'x', '{08:00}', '2026-11-01', null]);
record(39, 'A creator', 'update_medication with version 0', 'validation', codeOf(r));
r = await as('A', ins, [P, 'Direct bad', 'x', '{08:00,08:00}', '2026-11-01', null]);
record(40, 'A creator', 'direct INSERT with duplicate times (table check)', 'check_violation', codeOf(r));
r = await as('A', ins, [P, 'Direct bad', 'x', '{08:00:30}', '2026-11-01', null]);
record(41, 'A creator', 'direct INSERT with seconds in a time (table check)', 'check_violation', codeOf(r));
r = await as('A', `insert into public.medications (profile_id, name, dosage_instructions, reminder_times, treatment_start, remaining_quantity) values ($1, 'Partial stock', 'x', '{08:00}', '2026-11-01', 0) returning id`, [P]);
record(42, 'A creator', 'direct INSERT with quantity but no unit/threshold (table check)', 'check_violation', codeOf(r));

// ---- 7. deletes ----
r = await as('B', del, [P, medB.id, 9]);
record(43, 'B member', 'delete_medication with wrong version', 'stale_record', codeOf(r));
r = await as('B', del, [P, medB.id, 1]);
record(44, 'B member', 'delete_medication with current version', 'ok', codeOf(r));
r = await as('A', del, [P, medB.id, 1]);
record(45, 'A creator', 'delete the same medication again', 'stale_record', codeOf(r));
r = await as('A', upd, [P, medB.id, 1, 'Med', 'x', '{08:00}', '2026-11-01', null]);
record(46, 'A creator', 'update a medication deleted by someone else', 'stale_record', codeOf(r));
const P2 = (await as('D', `insert into public.family_profiles (name, date_of_birth, time_zone) values ('Other family', '1970-01-01', 'UTC') returning id`)).rows[0].id;
r = await as('D', upd, [P2, medA.id, 4, 'Med', 'x', '{08:00}', '2026-11-01', null]);
record(47, 'D outsider', 'update A\'s medication through D\'s own profile id', 'stale_record', codeOf(r));

// ---- 8. profile pending deletion hides everything ----
const pv = (await as('A', `select version from public.family_profiles where id = $1`, [P])).rows[0].version;
r = await as('A', `select public.request_profile_deletion($1, $2)`, [P, pv]);
record(48, 'A creator', 'request profile deletion (step 1)', 'ok', codeOf(r));
r = await as('B', `select count(*)::int as n from public.medications where profile_id = $1`, [P]);
record(49, 'B member', 'reads medications of a profile pending deletion', '0', String(r.rows?.[0].n));
r = await as('A', stock, [P, medA.id, 4, 1, 'tablets', 1]);
record(50, 'A creator', 'update stock of a profile pending deletion', 'not_found', codeOf(r));

const passed = results.filter((x) => x.pass).length;
console.log(`\n${passed}/${results.length} passed`);
const lines = [
  '# Local database checks: medications migration (PGlite emulation, NOT Supabase)',
  '',
  `Run: ${new Date().toISOString()} - ${(await db.query('select version()')).rows[0].version.split(',')[0]}`,
  'Migrations: Daniel 20261202000000 + 20261202000100, Mazen 20261208120000.',
  'Stand-ins: auth.users, auth.uid() from a request setting, roles anon/authenticated with Supabase-like default grants.',
  '',
  '| # | Who | Action | Expected | Actual | Result |',
  '|---|---|---|---|---|---|',
  ...results.map((x) => `| ${x.id} | ${x.who} | ${x.action} | ${x.expected} | ${String(x.actual).replace(/\|/g, '/')} | ${x.pass ? 'PASS' : 'FAIL'} |`),
  '',
  `**${passed}/${results.length} passed.**`,
];
writeFileSync(process.argv[3] ?? 'local-db-results.md', lines.join('\n'));
process.exit(passed === results.length ? 0 : 1);
