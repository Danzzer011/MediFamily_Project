-- =============================================================================
-- MediFamily: secure medical document deletion (Task 13)
-- Contract: MediFamily_Phase2_Database_Contract.md §1.11, §5.5, §6.4, §6.7, §7.1
-- Owner: Mohab. Status: PROPOSED DRAFT for review. NOT APPLIED to any database.
--
-- Runs after (and requires):
--   20261202000000_profiles_and_sharing.sql            (Daniel)  family_profiles, profile_members, require_version
--   20261202000100_shared_helpers_and_membership_rpcs.sql (Daniel)  tg_protect_columns, tg_bump_version
--   20261202120500_medical_documents_and_storage.sql   (Mohab)   medical_documents, bucket, insert trigger
--   20261203000100_medical_documents_secure_download.sql (Mohab)  no client read policy on the bucket
-- No shared (Daniel) function and no prescription (Mazen) object is created or changed here.
--
-- What it adds (all callable by the service role only, i.e. only from Edge Functions or an
-- operator's maintenance script; never by the app):
--   1. begin_document_deletion(actor, document, profile, expected_version)
--        checks the actor's CURRENT access (creator or accepted member; pending invitations,
--        revoked or left members and outsiders get 'not_found'), locks profile -> document,
--        rejects a stale version, sets deletion_pending = true and returns the storage path
--        from the row. From that commit on the row and its file are invisible to every client
--        (RLS "read with access" filters deletion_pending; download-document reads through it).
--   2. finish_document_deletion(document)
--        deletes the row only if it is pending AND its object is confirmed absent from
--        storage.objects; prescriptions lose the link through Mazen's FK (on delete set null)
--        and get version + 1 from the shared tg_bump_version trigger.
--   3. list_stalled_document_deletions(min_age)   operator view of interrupted deletions
--   4. list_orphan_document_objects(min_age, limit)  dry-run candidates for orphan cleanup
--   5. A stricter insert trigger: a document row can only be created for an upload younger
--      than 1 hour. Orphan cleanup only touches objects older than 24 hours, so an object it
--      removes can never be linked afterwards (closes the insert/cleanup race).
--
-- Who may resume a pending deletion (the "retry path"):
--   a) any user who has access to the profile NOW and sends the version the deletion was
--      started from (pending row version - 1: setting deletion_pending bumped it once);
--      the same request repeated by the original user therefore resumes, a stale screen does not;
--   b) the operator, with the service role, through the maintenance script (no actor).
--   Nobody else: outsiders, pending invitees, revoked members and callers of a profile that is
--   itself pending deletion get 'not_found'.
--
-- Errors (HANDOFF §6 order): 'not_allowed' (no actor / live row passed to finish),
-- 'validation:<text>' (bad arguments, before any read), 'not_found', 'stale_record',
-- 'storage_object_present' (finish refused: the file still exists; deletion stays pending).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Preflight
-- -----------------------------------------------------------------------------
do $$
declare
  v_prescriptions regclass := to_regclass('public.prescriptions');
  v_documents regclass := to_regclass('public.medical_documents');
  v_attachment smallint;
  v_prescription_profile smallint;
  v_document_id smallint;
  v_document_profile smallint;
begin
  if current_setting('server_version_num')::integer < 150000 then
    raise exception 'document deletion migration: PostgreSQL 15 or later is required';
  end if;
  if pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('abc', 'UTF8')), 'hex')
       is distinct from 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' then
    raise exception 'document deletion migration: SHA-256 self-check failed';
  end if;
  if to_regclass('public.medical_documents') is null then
    raise exception 'document deletion migration: apply 20261202120500_medical_documents_and_storage.sql first';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
              and policyname = 'medical-documents: read via document') then
    raise exception 'document deletion migration: apply 20261203000100_medical_documents_secure_download.sql first';
  end if;
  if to_regprocedure('public.require_version(integer)') is null
     or to_regclass('public.profile_members') is null
     or to_regprocedure('public.tg_bump_version()') is null then
    raise exception 'document deletion migration: Daniel''s shared migrations are missing';
  end if;
  if to_regprocedure('public.tg_medical_documents_before_insert()') is null then
    raise exception 'document deletion migration: medical_documents insert trigger function is missing';
  end if;

  -- The same-profile attachment FK must explicitly clear only the attachment.
  -- Bare SET NULL has a null confdelsetcols and would also clear profile_id.
  if v_prescriptions is not null then
    select attnum into v_attachment from pg_attribute
     where attrelid = v_prescriptions and attname = 'attachment_document_id' and not attisdropped and not attnotnull;
    select attnum into v_prescription_profile from pg_attribute
     where attrelid = v_prescriptions and attname = 'profile_id' and not attisdropped;
    select attnum into v_document_id from pg_attribute
     where attrelid = v_documents and attname = 'id' and not attisdropped;
    select attnum into v_document_profile from pg_attribute
     where attrelid = v_documents and attname = 'profile_id' and not attisdropped;

    if (select count(*) = 1 and coalesce(bool_and(
          c.conkey = array[v_attachment, v_prescription_profile]
          and c.confkey = array[v_document_id, v_document_profile]
          and c.confdeltype = 'n'
          and c.confdelsetcols is not distinct from array[v_attachment]
          and c.convalidated
        ), false)
        from pg_constraint c
        where c.contype = 'f' and c.conrelid = v_prescriptions and c.confrelid = v_documents)
      is distinct from true then
      raise exception 'document deletion migration: expected exactly one validated same-profile prescription FK with ON DELETE SET NULL (attachment_document_id)';
    end if;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. begin_document_deletion
--    Lock order: profile row first, then the document row (same order as
--    update_document_details, request_profile_deletion, revoke_member, leave_profile and the
--    insert trigger), so concurrent deletion/revocation/edits serialise without deadlocks.
-- -----------------------------------------------------------------------------
-- Keep only a digest of retired names. Storage removal can outlive its caller,
-- so a retired name must never be reused, even after the document row is gone.
create table public.medical_document_retired_paths (
  path_digest bytea primary key
);
alter table public.medical_document_retired_paths enable row level security;
revoke all on public.medical_document_retired_paths from public, anon, authenticated, service_role;

create function public.tg_medical_document_check_storage_path()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.bucket_id = 'medical-documents' then
    perform pg_advisory_xact_lock(hashtextextended(new.name, 13006));
    if exists (select 1 from public.medical_document_retired_paths r
                where r.path_digest = sha256(convert_to(new.name, 'UTF8'))) then
      raise exception 'validation:Choose a new upload name.';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.tg_medical_document_check_storage_path() from public, anon, authenticated, service_role;

create trigger medical_document_check_storage_path
before insert or update of bucket_id, name on storage.objects
for each row execute function public.tg_medical_document_check_storage_path();

-- Earlier deployments could already have pending rows. Reserve their names
-- before either the retry endpoint or the operator can remove their objects.
insert into public.medical_document_retired_paths (path_digest)
select sha256(convert_to(d.storage_path, 'UTF8'))
  from public.medical_documents d
 where d.deletion_pending
on conflict do nothing;

create function public.begin_document_deletion(
  p_actor_id         uuid,
  p_document_id      uuid,
  p_profile_id       uuid,
  p_expected_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile_id uuid;
  v_profile    public.family_profiles;
  v_document   public.medical_documents;
  v_is_accepted_member boolean;
begin
  -- 1. bad arguments -> before any record is read (reveals nothing)
  if p_actor_id is null then
    raise exception 'not_allowed';
  end if;
  perform public.require_version(p_expected_version);
  if p_document_id is null or p_profile_id is null then
    raise exception 'validation:Choose a document.';
  end if;

  -- 2. which profile (no lock yet); unknown id or another profile -> not_found
  select d.profile_id into v_profile_id
    from public.medical_documents d
   where d.id = p_document_id;
  if v_profile_id is null or v_profile_id <> p_profile_id then
    raise exception 'not_found';
  end if;

  -- 3. profile first, then the actor's CURRENT access, re-checked under the lock.
  --    Same rule as public.has_profile_access, but for an explicit actor (auth.uid() is not the
  --    user inside a service-role call, contract §5.5): creator or accepted member of a profile
  --    that is not pending deletion. Invitations never count.
  select p.* into v_profile
    from public.family_profiles p
   where p.id = v_profile_id
     for update;
  if not found or v_profile.deletion_pending then
    raise exception 'not_found';
  end if;

  -- Daniel's acceptance RPC creates the membership row. Revoking or leaving
  -- deletes it under the profile lock. Invitation status is stored separately.
  select exists (select 1 from public.profile_members m
                  where m.profile_id = v_profile_id and m.user_id = p_actor_id)
    into v_is_accepted_member;
  if not (v_profile.creator_id = p_actor_id or v_is_accepted_member) then
    raise exception 'not_found';
  end if;

  -- 4. then the document row, re-checked now that both are locked
  select d.* into v_document
    from public.medical_documents d
   where d.id = p_document_id
     for update;
  if not found or v_document.profile_id <> v_profile_id then
    raise exception 'not_found';
  end if;

  -- 5a. retry path: already pending (an earlier request was interrupted, or a concurrent one
  --     got here first). Setting deletion_pending bumped the version once, so the version the
  --     deletion was started from is version - 1. Nothing else can change a pending row
  --     (update_document_details refuses it, tg_protect_columns keeps the flag).
  if v_document.deletion_pending then
    if v_document.version - 1 <> p_expected_version then
      raise exception 'stale_record';
    end if;
  elsif v_document.version <> p_expected_version then
    raise exception 'stale_record';
  end if;

  -- 6. hide row and file from every client; tg_bump_version raises the version by 1
  perform pg_advisory_xact_lock(hashtextextended(v_document.storage_path, 13006));
  insert into public.medical_document_retired_paths (path_digest)
  values (sha256(convert_to(v_document.storage_path, 'UTF8')))
  on conflict do nothing;

  if v_document.deletion_pending then
    return jsonb_build_object('storage_path', v_document.storage_path, 'resumed', true);
  end if;

  update public.medical_documents d
     set deletion_pending = true
   where d.id = p_document_id;

  return jsonb_build_object('storage_path', v_document.storage_path, 'resumed', false);
end;
$$;

comment on function public.begin_document_deletion(uuid, uuid, uuid, integer) is
  'Service role only (delete-document Edge Function). Checks the actor''s current access, locks profile then document, rejects stale versions, marks the document deletion_pending and returns its storage path. Retry: pending + version - 1.';

-- -----------------------------------------------------------------------------
-- 2. finish_document_deletion
--    Deletes only a pending row, and only after its object is gone from storage.objects
--    (Storage removal succeeded or the object was already absent). Idempotent: a row that is
--    already gone (concurrent request, profile deletion) returns 'already_deleted'.
-- -----------------------------------------------------------------------------
create function public.finish_document_deletion(p_document_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile_id uuid;
  v_document   public.medical_documents;
begin
  if p_document_id is null then
    raise exception 'validation:Choose a document.';
  end if;

  select d.profile_id into v_profile_id
    from public.medical_documents d
   where d.id = p_document_id;
  if v_profile_id is null then
    return 'already_deleted';
  end if;

  -- profile first (no access check: the actor was checked in begin; this only finishes a
  -- deletion that is already pending), then the row
  perform 1 from public.family_profiles p where p.id = v_profile_id for update;

  select d.* into v_document
    from public.medical_documents d
   where d.id = p_document_id
     for update;
  if not found then
    return 'already_deleted';
  end if;
  if not v_document.deletion_pending then
    -- never deletes a live document, whatever the caller sends
    raise exception 'not_allowed';
  end if;
  if exists (select 1 from storage.objects o
              where o.bucket_id = 'medical-documents'
                and o.name = v_document.storage_path) then
    raise exception 'storage_object_present';
  end if;

  -- prescriptions.attachment_document_id -> NULL via Mazen's FK (ON DELETE SET NULL (column));
  -- that referential UPDATE fires the shared tg_bump_version trigger on prescriptions (version + 1).
  -- Prescription details, medicines and medication links are untouched.
  delete from public.medical_documents d
   where d.id = p_document_id
     and d.deletion_pending;

  return 'deleted';
end;
$$;

comment on function public.finish_document_deletion(uuid) is
  'Service role only. Deletes a deletion_pending document row once its storage object is confirmed absent; returns deleted or already_deleted.';

-- -----------------------------------------------------------------------------
-- 3. Interrupted deletions, for the operator (read only)
-- -----------------------------------------------------------------------------
create function public.list_stalled_document_deletions(p_min_age interval default interval '15 minutes')
returns table (document_id uuid, profile_id uuid, storage_path text, pending_since timestamptz, object_present boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select d.id, d.profile_id, d.storage_path, d.updated_at,
         exists (select 1 from storage.objects o
                  where o.bucket_id = 'medical-documents' and o.name = d.storage_path)
    from public.medical_documents d
   where d.deletion_pending
     and d.updated_at < now() - greatest(coalesce(p_min_age, interval '15 minutes'), interval '5 minutes')
   order by d.updated_at;
$$;

-- -----------------------------------------------------------------------------
-- 4. Orphan objects (dry run): uploaded files that no document row references
--    - bucket medical-documents only
--    - at least 24 hours old (a smaller p_min_age is raised to 24 hours); new rows can only be
--      created for uploads younger than 1 hour (section 5), so a candidate can never be linked
--    - skips profiles pending deletion (Daniel's delete-profile workflow removes those files)
--    - skips paths that do not follow {profile_id}/{upload_id}/{file_name}
--    Read only: removal happens in the operator script, object by object, after a fresh
--    claim with claim_orphan_document_object.
-- -----------------------------------------------------------------------------
create function public.list_orphan_document_objects(
  p_min_age interval default interval '7 days',
  p_limit   integer  default 500
)
returns table (object_name text, created_at timestamptz, size_bytes bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select o.name, o.created_at, (o.metadata ->> 'size')::bigint
    from storage.objects o
   where o.bucket_id = 'medical-documents'
     and o.created_at < now() - greatest(coalesce(p_min_age, interval '7 days'), interval '24 hours')
     and o.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]{8,64}/[^/]{1,255}$'
     and not exists (select 1 from public.medical_documents d where d.storage_path = o.name)
     and not exists (select 1 from public.family_profiles p
                      where p.id::text = split_part(o.name, '/', 1) and p.deletion_pending)
   order by o.created_at
   limit least(greatest(coalesce(p_limit, 500), 1), 1000);
$$;

-- Re-check right before removing ONE object (same rules as the listing).
create function public.is_orphan_document_object(p_object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from storage.objects o
     where o.bucket_id = 'medical-documents'
       and o.name = p_object_name
       and o.created_at < now() - interval '24 hours'
       and o.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]{8,64}/[^/]{1,255}$'
       and not exists (select 1 from public.medical_documents d where d.storage_path = o.name)
       and not exists (select 1 from public.family_profiles p
                        where p.id::text = split_part(o.name, '/', 1) and p.deletion_pending)
  );
$$;

-- Claim the reviewed orphan before removing it outside this transaction.
create function public.claim_orphan_document_object(p_object_name text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_object_name, 13006));
  if not public.is_orphan_document_object(p_object_name) then
    return false;
  end if;
  insert into public.medical_document_retired_paths (path_digest)
  values (sha256(convert_to(p_object_name, 'UTF8')))
  on conflict do nothing;
  return true;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Insert trigger: same checks as 20261202120500, plus "upload younger than 1 hour".
--    The app inserts the row immediately after its upload, so this never affects normal use;
--    it guarantees that an object old enough for orphan cleanup (>= 24 h) can no longer be
--    claimed by a new row. CREATE OR REPLACE keeps the existing trigger attached.
-- -----------------------------------------------------------------------------
create or replace function public.tg_medical_documents_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_object_mime    text;
  v_object_size    bigint;
  v_object_owner   text;
  v_object_created timestamptz;
begin
  perform public.lock_profile_for_change(new.profile_id);
  perform pg_advisory_xact_lock(hashtextextended(new.storage_path, 13006));
  if exists (select 1 from public.medical_document_retired_paths r
              where r.path_digest = sha256(convert_to(new.storage_path, 'UTF8'))) then
    raise exception 'validation:Choose the file again.';
  end if;

  select lower(o.metadata ->> 'mimetype'),
         (o.metadata ->> 'size')::bigint,
         o.owner_id,
         o.created_at
    into v_object_mime, v_object_size, v_object_owner, v_object_created
    from storage.objects o
   where o.bucket_id = 'medical-documents'
     and o.name = new.storage_path;

  if not found then
    raise exception 'validation:The file was not uploaded. Try again.';
  end if;
  if v_object_owner is distinct from (select auth.uid())::text then
    raise exception 'not_allowed';
  end if;
  if v_object_mime is null or v_object_mime is distinct from new.mime_type then
    raise exception 'validation:The uploaded file type does not match the document.';
  end if;
  if v_object_size is null or v_object_size < 1 or v_object_size > 10485760 then
    raise exception 'validation:The file must be between 1 byte and 10 MiB.';
  end if;
  -- new: an old upload cannot be linked (orphan cleanup works on objects >= 24 h old)
  if v_object_created is null or v_object_created < clock_timestamp() - interval '1 hour' then
    raise exception 'validation:The upload has expired. Choose the file again.';
  end if;

  return new;
end;
$$;

revoke all on function public.tg_medical_documents_before_insert() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. Privileges: service role only. No client may call any of these, and clients keep
--    having no UPDATE/DELETE on documents or files.
-- -----------------------------------------------------------------------------
revoke all on function public.begin_document_deletion(uuid, uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.finish_document_deletion(uuid)                     from public, anon, authenticated;
revoke all on function public.list_stalled_document_deletions(interval)          from public, anon, authenticated;
revoke all on function public.list_orphan_document_objects(interval, integer)    from public, anon, authenticated;
revoke all on function public.is_orphan_document_object(text)                    from public, anon, authenticated;
revoke all on function public.claim_orphan_document_object(text)                 from public, anon, authenticated;

grant execute on function public.begin_document_deletion(uuid, uuid, uuid, integer) to service_role;
grant execute on function public.finish_document_deletion(uuid)                     to service_role;
grant execute on function public.list_stalled_document_deletions(interval)          to service_role;
grant execute on function public.list_orphan_document_objects(interval, integer)    to service_role;
grant execute on function public.is_orphan_document_object(text)                    to service_role;
grant execute on function public.claim_orphan_document_object(text)                 to service_role;

-- -----------------------------------------------------------------------------
-- 7. Post-checks (the migration rolls back if any fails)
-- -----------------------------------------------------------------------------
do $$
declare
  v_fn text;
begin
  -- clients still have no direct UPDATE / DELETE on documents
  if has_table_privilege('authenticated', 'public.medical_documents', 'UPDATE')
     or has_table_privilege('authenticated', 'public.medical_documents', 'DELETE')
     or has_table_privilege('anon', 'public.medical_documents', 'UPDATE')
     or has_table_privilege('anon', 'public.medical_documents', 'DELETE') then
    raise exception 'document deletion migration: clients must not have UPDATE/DELETE on medical_documents';
  end if;

  -- no client-reachable DELETE/UPDATE/SELECT/ALL storage policy for this bucket
  if exists (select 1 from pg_policies
              where schemaname = 'storage' and tablename = 'objects'
                and cmd in ('SELECT', 'ALL', 'UPDATE', 'DELETE')
                and (coalesce(qual, '') like '%medical-documents%'
                     or coalesce(with_check, '') like '%medical-documents%'
                     or coalesce(qual, '') not like '%bucket_id%')) then
    raise exception 'document deletion migration: a storage policy gives clients read/change/delete access to medical-documents';
  end if;

  -- the new functions: not executable by anon/authenticated, executable by service_role
  foreach v_fn in array array[
    'public.begin_document_deletion(uuid, uuid, uuid, integer)',
    'public.finish_document_deletion(uuid)',
    'public.list_stalled_document_deletions(interval)',
    'public.list_orphan_document_objects(interval, integer)',
    'public.is_orphan_document_object(text)',
    'public.claim_orphan_document_object(text)'
  ] loop
    if has_function_privilege('anon', v_fn, 'execute')
       or has_function_privilege('authenticated', v_fn, 'execute') then
      raise exception 'document deletion migration: % must not be executable by clients', v_fn;
    end if;
    if not has_function_privilege('service_role', v_fn, 'execute') then
      raise exception 'document deletion migration: % must be executable by service_role', v_fn;
    end if;
  end loop;
end;
$$;
