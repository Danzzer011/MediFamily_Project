-- Profile deletion step 2 – hosted checks for the SQL editor of the TEST project (medifamily-test).
-- READ ONLY: every statement is a SELECT. Run each part on its own and copy the results into the
-- live results file (counts and yes/no only: no ids, emails, paths or keys).
--
--   Part A  preflight, before applying 20261208000100_profile_deletion_step2.sql   -> stop if any row says false
--   Part B  snapshot, before the live run and again after it                        -> must be identical
--   Part C  operator check after the live run (database rows and Storage objects)   -> every count 0
--   Part D  after the migration: trigger order and privileges

-- =============================================================================
-- Part A. Preflight
-- =============================================================================
select 'profiles and sharing migrations' as prerequisite,
       to_regclass('public.family_profiles') is not null
       and to_regclass('public.profile_members') is not null
       and to_regclass('public.profile_invitations') is not null
       and to_regprocedure('public.require_version(integer)') is not null as ok
union all
select 'medical documents (Task 11A)', to_regclass('public.medical_documents') is not null
union all
select 'document deletion (Task 13)', to_regclass('public.medical_document_retired_paths') is not null
       and to_regprocedure('public.finish_document_deletion(uuid)') is not null
       and to_regprocedure('public.claim_orphan_document_object(text)') is not null
union all
select 'Task 13 Storage trigger present', exists (
         select 1 from pg_trigger t where t.tgrelid = 'storage.objects'::regclass
            and t.tgname = 'medical_document_check_storage_path' and not t.tgisinternal)
union all
select 'step 2 not applied yet', to_regprocedure('public.begin_profile_deletion(uuid,uuid,integer)') is null
       and to_regprocedure('public.list_my_unfinished_profile_deletions()') is null
       and not exists (select 1 from pg_trigger t where t.tgrelid = 'storage.objects'::regclass
                        and t.tgname = 'medical_document_a_profile_guard')
union all
select 'every foreign key to family_profiles is ON DELETE CASCADE', not exists (
         select 1 from pg_constraint c
          where c.contype = 'f' and c.confrelid = 'public.family_profiles'::regclass and c.confdeltype <> 'c')
union all
select 'no profile is pending deletion before the run', not exists (
         select 1 from public.family_profiles where deletion_pending)
union all
select 'clients cannot delete family_profiles rows', not has_table_privilege('authenticated', 'public.family_profiles', 'DELETE')
       and not has_table_privilege('anon', 'public.family_profiles', 'DELETE');

-- foreign keys to family_profiles (for the report: table, constraint, on delete)
select c.conrelid::regclass as referencing_table, c.conname,
       case c.confdeltype when 'c' then 'cascade' when 'n' then 'set null' when 'r' then 'restrict'
                          when 'a' then 'no action' when 'd' then 'set default' end as on_delete
  from pg_constraint c
 where c.contype = 'f' and c.confrelid = 'public.family_profiles'::regclass
 order by 1, 2;

-- triggers on storage.objects and who owns the table (Task 13's trigger was created the same way)
select t.tgname, p.proname as function_name, p.prosecdef as security_definer, t.tgenabled
  from pg_trigger t join pg_proc p on p.oid = t.tgfoid
 where t.tgrelid = 'storage.objects'::regclass and not t.tgisinternal
 order by t.tgname;
select pg_get_userbyid(relowner) as storage_objects_owner, current_user as running_as
  from pg_class where oid = 'storage.objects'::regclass;

-- =============================================================================
-- Part B. Snapshot of everything that is NOT synthetic test data (run before and after the live run)
--         Synthetic accounts are mf-pdel-<run>-<a|b|d>@example.com; everything else must not change.
-- =============================================================================
with synthetic as (select id from auth.users where email like 'mf-pdel-%@example.com')
select
  (select count(*) from public.family_profiles where creator_id not in (select id from synthetic)) as profiles,
  (select count(*) from public.family_profiles where deletion_pending)                              as pending_profiles,
  (select count(*) from public.profile_members where user_id not in (select id from synthetic))     as memberships,
  (select count(*) from public.medical_documents d
     join public.family_profiles p on p.id = d.profile_id
    where p.creator_id not in (select id from synthetic))                                           as documents,
  (select count(*) from public.medical_documents where deletion_pending)                            as pending_documents,
  (select count(*) from storage.objects
    where bucket_id = 'medical-documents'
      and coalesce(owner_id, '') not in (select id::text from synthetic))                           as storage_objects,
  (select max(updated_at) from public.family_profiles where creator_id not in (select id from synthetic)) as last_profile_change;

-- =============================================================================
-- Part C. Operator check after the live run: real rows and Storage objects, not RLS visibility.
--         Replace RUNID with the run id printed in the results file name (lower case).
-- =============================================================================
with synthetic as (select id from auth.users where email like 'mf-pdel-' || lower('RUNID') || '-%@example.com')
select
  (select count(*) from synthetic)                                                         as synthetic_accounts_found, -- expect 3
  (select count(*) from public.family_profiles where creator_id in (select id from synthetic)) as profiles_left,        -- expect 0 (P, Q, R, S)
  (select count(*) from public.profile_members where user_id in (select id from synthetic))    as memberships_left,     -- expect 0
  (select count(*) from public.profile_invitations
    where recipient_user_id in (select id from synthetic))                                     as invitations_left,     -- expect 0
  (select count(*) from storage.objects
    where bucket_id = 'medical-documents' and owner_id in (select id::text from synthetic))    as storage_objects_left, -- expect 0
  (select count(*) from public.family_profiles where deletion_pending)                         as pending_profiles;     -- expect 0
-- The 3 synthetic accounts stay in auth.users (removing them is a separate, approved step).

-- =============================================================================
-- Part D. After applying the migration: trigger order, function privileges
-- =============================================================================
select t.tgname from pg_trigger t
 where t.tgrelid = 'storage.objects'::regclass and not t.tgisinternal
   and t.tgname in ('medical_document_a_profile_guard', 'medical_document_check_storage_path')
 order by t.tgname; -- expect the guard first (Postgres fires BEFORE triggers in name order)

select p.proname,
       has_function_privilege('anon', p.oid, 'execute')          as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
       has_function_privilege('service_role', p.oid, 'execute')  as service_role
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('begin_profile_deletion', 'resume_profile_deletion', 'finish_profile_deletion',
                     'list_stalled_profile_deletions', 'list_my_unfinished_profile_deletions',
                     'profile_storage_work', 'retire_profile_storage', 'tg_medical_document_profile_guard')
 order by 1;
-- expect: list_my_unfinished_profile_deletions -> authenticated only; begin/resume/finish/list_stalled -> service_role
-- only; profile_storage_work, retire_profile_storage, tg_medical_document_profile_guard -> nobody
