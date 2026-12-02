-- Database checks for 20261202000100_shared_helpers_and_membership_rpcs.sql.
-- Run in the Supabase SQL Editor of the TEST project, after the migration.
-- Uses temporary tables only (nothing is saved). The last result shows one row per check:
--   check | pass | detail
-- "info" rows (pass is null) report settings for the review (RLS enabled/forced, function owners).

create temporary table mf_check (n serial, check_name text, pass boolean, detail text);

-- A table shaped like a medical_documents row, and one with only a few columns.
create temporary table mf_doc (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deletion_pending boolean not null default false,
  title text,
  storage_path text,
  original_file_name text,
  mime_type text,
  linked_id uuid
);
create temporary table mf_plain (id uuid primary key default gen_random_uuid(), note text);

create trigger mf_doc_10_insert_defaults before insert on mf_doc
  for each row execute function public.tg_set_insert_defaults();
create trigger mf_doc_20_protect_columns before update on mf_doc
  for each row execute function public.tg_protect_columns('linked_id');
create trigger mf_doc_30_bump_version before update on mf_doc
  for each row execute function public.tg_bump_version();
create trigger mf_plain_10_insert_defaults before insert on mf_plain
  for each row execute function public.tg_set_insert_defaults();
create trigger mf_plain_20_protect_columns before update on mf_plain
  for each row execute function public.tg_protect_columns();
create trigger mf_plain_30_bump_version before update on mf_plain
  for each row execute function public.tg_bump_version();

do $$
declare
  v_profile uuid := gen_random_uuid();
  v_link uuid := gen_random_uuid();
  r mf_doc;
  before_row mf_doc;
  v_plain uuid;
begin
  -- insert: the app tries to choose version, times and the deletion flag
  insert into mf_doc (profile_id, version, created_at, updated_at, deletion_pending, title, storage_path, original_file_name, mime_type, linked_id)
  values (v_profile, 9, '2000-01-01', '2000-01-01', true, 'Scan', v_profile || '/u1/scan.pdf', 'scan.pdf', 'application/pdf', v_link)
  returning * into r;
  insert into mf_check (check_name, pass, detail) values
    ('insert: version starts at 1', r.version = 1, 'version ' || r.version),
    ('insert: created_at/updated_at set by the database', r.created_at > now() - interval '1 minute' and r.updated_at > now() - interval '1 minute', r.created_at::text),
    ('insert: deletion_pending starts false', r.deletion_pending = false, r.deletion_pending::text);

  -- update: the app tries to change protected columns and send its own version
  before_row := r;
  update mf_doc set
    id = gen_random_uuid(), profile_id = gen_random_uuid(), created_at = '2000-01-01',
    storage_path = 'other/path', original_file_name = 'evil.exe', mime_type = 'text/html',
    linked_id = gen_random_uuid(), version = 50, title = 'Scan (renamed)'
  where id = before_row.id
  returning * into r;
  insert into mf_check (check_name, pass, detail) values
    ('update: version +1 exactly once (app value ignored)', r.version = before_row.version + 1, before_row.version || ' -> ' || r.version),
    ('update: id, profile_id, created_at unchanged', r.id = before_row.id and r.profile_id = before_row.profile_id and r.created_at = before_row.created_at, 'kept'),
    ('update: storage_path, original_file_name, mime_type unchanged',
      r.storage_path = before_row.storage_path and r.original_file_name = before_row.original_file_name and r.mime_type = before_row.mime_type,
      r.storage_path || ', ' || r.original_file_name || ', ' || r.mime_type),
    ('update: extra protected column (trigger argument) unchanged', r.linked_id = before_row.linked_id, 'linked_id kept'),
    ('update: normal columns still change', r.title = 'Scan (renamed)', r.title),
    ('update: updated_at refreshed', r.updated_at >= before_row.updated_at, r.updated_at::text);

  -- a second update: one more version, still exactly +1
  update mf_doc set title = 'Scan 2' where id = r.id returning * into r;
  insert into mf_check (check_name, pass, detail) values
    ('second update: version +1 again', r.version = 3, 'version ' || r.version);

  -- deletion flag: can be set, cannot be cleared again
  update mf_doc set deletion_pending = true where id = r.id returning * into r;
  update mf_doc set deletion_pending = false where id = r.id returning * into r;
  insert into mf_check (check_name, pass, detail) values
    ('deletion_pending cannot be cleared once true', r.deletion_pending = true, r.deletion_pending::text);

  -- a table without version, timestamps or deletion flag
  insert into mf_plain (note) values ('a') returning id into v_plain;
  update mf_plain set note = 'b' where id = v_plain;
  insert into mf_check (check_name, pass, detail) values
    ('table without version/timestamps works', (select note from mf_plain where id = v_plain) = 'b', 'no missing-column error');
end;
$$;

-- privileges and settings
insert into mf_check (check_name, pass, detail)
select 'trigger functions not executable by app roles',
       not has_function_privilege('authenticated', 'public.tg_set_insert_defaults()', 'execute')
       and not has_function_privilege('authenticated', 'public.tg_protect_columns()', 'execute')
       and not has_function_privilege('authenticated', 'public.tg_bump_version()', 'execute')
       and not has_function_privilege('anon', 'public.tg_bump_version()', 'execute'),
       'authenticated/anon cannot execute';

insert into mf_check (check_name, pass, detail)
select 'membership RPCs: authenticated yes, anon no',
       has_function_privilege('authenticated', 'public.leave_profile(uuid)', 'execute')
       and has_function_privilege('authenticated', 'public.revoke_member(uuid, uuid)', 'execute')
       and not has_function_privilege('anon', 'public.leave_profile(uuid)', 'execute')
       and not has_function_privilege('anon', 'public.revoke_member(uuid, uuid)', 'execute'),
       'checked';

insert into mf_check (check_name, pass, detail)
select 'profile_members: no direct DELETE/UPDATE/INSERT for the app',
       not has_table_privilege('authenticated', 'public.profile_members', 'delete')
       and not has_table_privilege('authenticated', 'public.profile_members', 'update')
       and not has_table_privilege('authenticated', 'public.profile_members', 'insert'),
       'select only';

insert into mf_check (check_name, pass, detail)
select 'new functions use an empty search_path',
       bool_and(coalesce(array_to_string(p.proconfig, ',') like '%search_path=""%', false)),
       string_agg(p.proname || ': ' || coalesce(array_to_string(p.proconfig, ','), 'none'), '; ')
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('tg_set_insert_defaults', 'tg_protect_columns', 'tg_bump_version', 'leave_profile', 'revoke_member', 'respond_to_invitation');

-- for the review: row-level security enabled vs forced, and who owns the server functions
insert into mf_check (check_name, pass, detail)
select 'info: RLS on ' || c.relname, null,
       'enabled=' || c.relrowsecurity || ', forced=' || c.relforcerowsecurity
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('family_profiles', 'profile_members', 'profile_invitations');

insert into mf_check (check_name, pass, detail)
select 'info: owner of security definer functions', null,
       string_agg(distinct r.rolname || ' (superuser=' || r.rolsuper || ', bypassrls=' || r.rolbypassrls || ')', '; ')
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
join pg_roles r on r.oid = p.proowner
where n.nspname = 'public' and p.prosecdef;

select check_name as "check", pass, detail from mf_check order by n;
