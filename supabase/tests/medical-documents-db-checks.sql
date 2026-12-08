-- Medical documents migration: database checks for the SQL Editor of the TEST project
-- (medifamily-test). Run as the project owner. Read-only, except part C, which runs inside a
-- transaction that is always rolled back. Synthetic values only.
--
-- A. BEFORE applying 20261202120500_medical_documents_and_storage.sql
-- B. AFTER applying it
-- C. Trigger behaviour on synthetic rows (rolled back)
-- D. Manual concurrency check (two SQL Editor tabs)

-- =============================================================================
-- A. Before applying
-- =============================================================================
-- A1. Confirm the target project (should be the medifamily-test project's database)
select current_database() as database, version() as postgres_version;

-- A2. Daniel's two migrations are applied: all of these must be non-null
select to_regclass('public.family_profiles')                      as family_profiles,
       to_regprocedure('public.has_profile_access(uuid)')         as has_profile_access,
       to_regprocedure('public.require_version(integer)')         as require_version,
       to_regprocedure('public.lock_profile_for_change(uuid)')    as lock_profile_for_change,
       to_regprocedure('public.tg_set_insert_defaults()')         as tg_set_insert_defaults,
       to_regprocedure('public.tg_protect_columns()')             as tg_protect_columns,
       to_regprocedure('public.tg_bump_version()')                as tg_bump_version,
       to_regprocedure('public.leave_profile(uuid)')              as leave_profile;

-- A3. The medical documents migration is NOT applied yet: all must be null / zero
select to_regclass('public.medical_documents')                                              as medical_documents_table,
       to_regprocedure('public.update_document_details(uuid,integer,text,text,date)')        as update_document_details,
       (select count(*) from storage.buckets where id = 'medical-documents')                  as bucket_count,
       (select count(*) from pg_policies where schemaname = 'storage' and policyname like 'medical-documents:%') as storage_policy_count;

-- A4. Storage owner column and metadata keys used by the insert trigger (expect owner_id text)
select column_name, data_type
  from information_schema.columns
 where table_schema = 'storage' and table_name = 'objects' and column_name in ('owner_id', 'owner', 'metadata', 'name', 'bucket_id');

-- A5. Existing policies on storage.objects (permissive policies are OR-ed: anything without a
--     bucket filter, or for all buckets, would also apply to medical-documents). Review every row.
select policyname, permissive, cmd, roles, qual, with_check
  from pg_policies
 where schemaname = 'storage' and tablename = 'objects'
 order by policyname;

-- =============================================================================
-- B. After applying
-- =============================================================================
-- B1. Table, RLS enabled and NOT forced (team decision)
select c.relname, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relname = 'medical_documents';

-- B2. Table privileges: authenticated has SELECT and column-level INSERT only; anon nothing
select grantee, privilege_type
  from information_schema.role_table_grants
 where table_schema = 'public' and table_name = 'medical_documents' and grantee in ('anon', 'authenticated')
 order by grantee, privilege_type;
select grantee, column_name, privilege_type
  from information_schema.column_privileges
 where table_schema = 'public' and table_name = 'medical_documents' and grantee = 'authenticated' and privilege_type = 'INSERT'
 order by column_name;  -- expect exactly the 7 client columns

-- B3. Trigger order (name order within before insert / before update)
select tgname, pg_get_triggerdef(t.oid)
  from pg_trigger t
 where t.tgrelid = 'public.medical_documents'::regclass and not t.tgisinternal
 order by tgname;  -- expect 10_insert_defaults, 15_before_insert, 20_protect_columns, 30_bump_version

-- B4. Function settings and execute privileges
select p.proname, p.prosecdef as security_definer, p.proconfig,
       has_function_privilege('anon', p.oid, 'execute')          as anon_exec,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_exec
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in ('update_document_details', 'tg_medical_documents_before_insert');
-- expect: both security_definer, search_path="" ; update_document_details: anon false, authenticated true;
--         trigger function: anon false, authenticated false

-- B5. Policies of this module
select schemaname, tablename, policyname, cmd, roles
  from pg_policies
 where (schemaname = 'public' and tablename = 'medical_documents')
    or (schemaname = 'storage' and policyname like 'medical-documents:%')
 order by schemaname, policyname;  -- expect 2 table policies (SELECT, INSERT) and 2 storage policies (INSERT, SELECT)

-- B6. Bucket configuration
select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'medical-documents';
-- expect public = false, 10485760, the five canonical types

-- =============================================================================
-- C. Trigger behaviour on synthetic rows (always rolled back)
-- =============================================================================
-- Inserting through the real table needs a signed-in user and an uploaded object, so this part
-- checks the shared update triggers directly: protected columns are KEPT (not an error), the
-- version goes up by one, and deletion_pending cannot be cleared.
begin;
  -- run as the table owner with triggers active; disable only the module insert trigger,
  -- which needs a session and an uploaded object
  alter table public.medical_documents disable trigger medical_documents_15_before_insert;
  -- family_profiles_before_write sets creator_id = auth.uid(): act as an existing synthetic test
  -- account for this transaction only (needs at least one account from the integration runs)
  select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users order by created_at desc limit 1), 'role', 'authenticated')::text, true);
  insert into public.family_profiles (id, name, date_of_birth)
  values ('11111111-1111-4111-8111-111111111111', 'Synthetic check profile', '1970-01-01');
  insert into public.medical_documents (id, profile_id, title, category, relevant_date, storage_path, original_file_name, mime_type, version)
  values ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'Synthetic', 'scan', '2026-12-01',
          '11111111-1111-4111-8111-111111111111/abcdefgh/scan.jpg', 'scan.jpg', 'image/jpeg', 99);
  select 'C1 insert: version should be 1' as check, version from public.medical_documents where id = '22222222-2222-4222-8222-222222222222';
  update public.medical_documents
     set title = 'Renamed', storage_path = '11111111-1111-4111-8111-111111111111/zzzzzzzz/other.pdf',
         mime_type = 'application/pdf', original_file_name = 'other.pdf', version = 50
   where id = '22222222-2222-4222-8222-222222222222';
  select 'C2 update: title changed, file columns kept, version 2' as check, title, storage_path, mime_type, original_file_name, version
    from public.medical_documents where id = '22222222-2222-4222-8222-222222222222';
  update public.medical_documents set deletion_pending = true where id = '22222222-2222-4222-8222-222222222222';
  update public.medical_documents set deletion_pending = false where id = '22222222-2222-4222-8222-222222222222';
  select 'C3 deletion_pending stays true' as check, deletion_pending, version
    from public.medical_documents where id = '22222222-2222-4222-8222-222222222222';
rollback;

-- =============================================================================
-- D. Manual concurrency check (lock order), two SQL Editor tabs, synthetic data
-- =============================================================================
-- Tab 1: begin; select * from public.family_profiles where id = '<synthetic profile>' for update;  -- hold
-- Tab 2 (as a member, via the app or the integration runner): insert a medical_documents row for that
--        profile -> it must WAIT (the insert trigger calls lock_profile_for_change).
-- Tab 1: update public.family_profiles set deletion_pending = true where id = '<synthetic profile>'; commit;
-- Tab 2: the insert must now fail with 'not_found' (no row created).
