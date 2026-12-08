// Applies Mohab's deletion migration AFTER the prescriptions draft, so his own guard
// ("expected exactly one validated same-profile prescription FK with ON DELETE SET NULL
// (attachment_document_id)") judges the draft. Then repeats with a broken FK to show the guard bites.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const [repo, mohab] = process.argv.slice(2);
const stubs = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth; create table auth.users (id uuid primary key, email text unique);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[], owner uuid, created_at timestamptz default now(), updated_at timestamptz default now());
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets (id), name text, owner uuid, owner_id text,
    created_at timestamptz default now(), updated_at timestamptz default now(), last_accessed_at timestamptz default now(), metadata jsonb, version text, user_metadata jsonb, unique (bucket_id, name));
  create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:greatest(array_length(string_to_array(name, '/'), 1) - 1, 0)] $$;
  create function storage.filename(name text) returns text language sql immutable as $$ select (string_to_array(name, '/'))[array_length(string_to_array(name, '/'), 1)] $$;
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated, service_role;
  grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
  grant select on storage.buckets to anon, authenticated, service_role;`;
const read = (p) => readFileSync(p, 'utf8');
async function run(label, draftSql) {
  const db = new PGlite();
  await db.exec(stubs);
  for (const f of ['20261202000000_profiles_and_sharing.sql', '20261202000100_shared_helpers_and_membership_rpcs.sql'])
    await db.exec(read(join(repo, 'supabase/migrations', f)));
  await db.exec(read(join(mohab, '20261202120500_medical_documents_and_storage.sql')));
  await db.exec(read(join(mohab, '20261203000100_medical_documents_secure_download.sql')));
  await db.exec(read(join(repo, 'supabase/migrations/20261208120000_medications_and_stock.sql')));
  await db.exec(draftSql);
  try {
    await db.exec(read(join(mohab, '20261206000100_medical_documents_deletion.sql')));
    console.log(`${label}: Mohab's guard ACCEPTED the prescriptions FK`);
  } catch (e) {
    console.log(`${label}: Mohab's guard REJECTED: ${e.message}`);
  }
}
const draft = read(join(repo, 'supabase/migrations/20261208120100_prescriptions.sql'));
await run('real draft', draft);
await run('broken draft (ON DELETE NO ACTION)', draft.replace('on delete set null (attachment_document_id)', 'on delete no action'));
