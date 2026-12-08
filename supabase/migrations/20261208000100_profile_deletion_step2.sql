-- =============================================================================
-- MediFamily: profile deletion step 2 – remove the profile's files, then the profile itself
-- Owner: Daniel. Status: DRAFT for review with Mohab. NOT APPLIED to any database.
--
-- Runs after (and requires):
--   20261202000000_profiles_and_sharing.sql              (Daniel) family_profiles, require_version, step 1
--   20261202000100_shared_helpers_and_membership_rpcs.sql (Daniel) profile_members RPCs, shared triggers
--   20261202120500_medical_documents_and_storage.sql      (Mohab)  medical_documents, bucket, upload policy
--   20261203000100_medical_documents_secure_download.sql  (Mohab)  no client read policy on the bucket
--   20261206000100_medical_documents_deletion.sql         (Mohab)  retired paths, path lock, document deletion
-- Follows Mohab's document deletion contract (addendum, Task 13): the same path-retirement table, the same
-- transaction-scoped advisory lock per path (hashtextextended(path, 13006)), profile-first locking, a
-- pending state that hides everything before any file is removed, removal through the Storage API only,
-- and a finish step that refuses while a file still exists.
--
-- Flow (Edge Function delete-profile, service role; the app calls only list_my_unfinished_profile_deletions, 6c):
--   1. begin_profile_deletion(actor, profile, expected_version)
--        creator only; marks the profile pending (= step 1: hidden from everyone, pending invitations
--        cancelled) if it is not pending yet; marks every live document of the profile pending; retires
--        the names of the profile's files (a batch at a time) and returns the ones that still exist.
--   2. the Edge Function removes those objects with the Storage API, then calls begin again until
--      nothing is left ("more" = false).
--   3. finish_profile_deletion(profile)
--        deletes the profile row only if it is pending and no file of it is left or un-retired; every
--        record of every module goes with it through ON DELETE CASCADE.
-- Retry: the same request again (the creator, with the version the deletion was confirmed from =
-- pending version - 1, because marking the profile pending raised the version once). The operator can
-- continue an interrupted deletion without an actor: resume_profile_deletion + finish_profile_deletion.
--
-- Lock order: profile row -> its document rows (by id) -> path advisory locks (by name). This is the
-- order of begin_document_deletion and of the document insert trigger (profile -> path), and every
-- sharing RPC locks the profile first, so nothing here can deadlock with them.
--
-- Errors (HANDOFF §6 order): 'not_allowed' (no actor; member; live profile passed to finish/resume),
-- 'validation:<text>' (bad arguments, before any read), 'not_found' (missing, outsider; anyone but the
-- creator once the profile is pending), 'stale_record' (version), 'storage_object_present' (finish
-- refused, the profile stays pending; continue with begin/resume).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Preflight
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.family_profiles') is null
     or to_regclass('public.profile_members') is null
     or to_regclass('public.profile_invitations') is null
     or to_regprocedure('public.require_version(integer)') is null then
    raise exception 'profile deletion step 2: Daniel''s profile and sharing migrations are missing';
  end if;
  if to_regclass('public.medical_documents') is null then
    raise exception 'profile deletion step 2: apply 20261202120500_medical_documents_and_storage.sql first';
  end if;
  if to_regclass('public.medical_document_retired_paths') is null
     or to_regprocedure('public.finish_document_deletion(uuid)') is null then
    raise exception 'profile deletion step 2: apply 20261206000100_medical_documents_deletion.sql first';
  end if;
  if to_regclass('storage.objects') is null then
    raise exception 'profile deletion step 2: Supabase Storage schema is missing';
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. Internal: the profile's names that still need work
--    = names of its documents and of every object in its folder, where the object still exists or the
--      name is not retired yet. Only called while the profile row is locked and pending.
-- -----------------------------------------------------------------------------
create function public.profile_storage_work(p_profile_id uuid)
returns table (name text, object_present boolean)
language sql
stable
security definer
set search_path = ''
as $$
  with names as (
    select d.storage_path as name
      from public.medical_documents d
     where d.profile_id = p_profile_id
    union
    select o.name
      from storage.objects o
     where o.bucket_id = 'medical-documents'
       -- the profile's own folder. The upload policy only accepts the canonical lower-case uuid as the
       -- folder, and a uuid has no LIKE wildcards ('%', '_'), so this prefix match is exact and can use
       -- the name index of storage.objects.
       and o.name like p_profile_id::text || '/%'
  )
  select n.name,
         exists (select 1 from storage.objects o
                  where o.bucket_id = 'medical-documents' and o.name = n.name) as object_present
    from names n
   where exists (select 1 from storage.objects o
                  where o.bucket_id = 'medical-documents' and o.name = n.name)
      or not exists (select 1 from public.medical_document_retired_paths r
                      where r.path_digest = sha256(convert_to(n.name, 'UTF8')));
$$;

-- -----------------------------------------------------------------------------
-- 2. Internal: hide the profile's documents and retire a batch of its names.
--    Returns the names in the batch whose object still exists (to remove with the Storage API) and
--    whether more names remain after this batch. Batches keep the number of advisory locks held by
--    one transaction small (each lock stays until commit).
-- -----------------------------------------------------------------------------
create function public.retire_profile_storage(p_profile_id uuid, p_batch_size integer default 200)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_batch   integer := least(greatest(coalesce(p_batch_size, 200), 1), 500);
  v_item    record;
  v_remove  text[] := '{}';
  v_count   integer := 0;
  v_total   integer;
begin
  -- documents second (the caller holds the profile lock): lock them in id order, then hide the live
  -- ones. Setting deletion_pending raises each version once (tg_bump_version) and cannot be undone
  -- (tg_protect_columns), exactly as begin_document_deletion does.
  perform 1
     from public.medical_documents d
    where d.profile_id = p_profile_id
    order by d.id
      for update;
  update public.medical_documents d
     set deletion_pending = true
   where d.profile_id = p_profile_id
     and not d.deletion_pending;

  select count(*) into v_total from public.profile_storage_work(p_profile_id);

  -- paths last, in name order, each under the shared path lock (same key as uploads, document
  -- inserts, document deletion and orphan claims), so a name can never be reused once retired
  for v_item in
    select w.name from public.profile_storage_work(p_profile_id) w order by w.name limit v_batch
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_item.name, 13006));
    insert into public.medical_document_retired_paths (path_digest)
    values (sha256(convert_to(v_item.name, 'UTF8')))
    on conflict do nothing;
    -- checked after taking the lock: an upload of this exact name has either finished or is refused
    if exists (select 1 from storage.objects o
                where o.bucket_id = 'medical-documents' and o.name = v_item.name) then
      v_remove := v_remove || v_item.name;
    end if;
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object('object_names', to_jsonb(v_remove), 'more', v_total > v_count);
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. begin_profile_deletion (Edge Function, for the creator)
-- -----------------------------------------------------------------------------
create function public.begin_profile_deletion(
  p_actor_id         uuid,
  p_profile_id       uuid,
  p_expected_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.family_profiles;
  v_resumed boolean;
  v_result  jsonb;
begin
  -- 1. bad arguments -> before any record is read (reveals nothing)
  if p_actor_id is null then
    raise exception 'not_allowed';
  end if;
  perform public.require_version(p_expected_version);
  if p_profile_id is null then
    raise exception 'validation:Choose a profile.';
  end if;

  -- 2. profile first, re-checked under the lock
  select p.* into v_profile
    from public.family_profiles p
   where p.id = p_profile_id
     for update;
  if not found then
    raise exception 'not_found';
  end if;

  v_resumed := v_profile.deletion_pending;
  if not v_resumed then
    -- same rules as request_profile_deletion (step 1), for an explicit actor:
    -- creator -> allowed; accepted member -> not_allowed; anyone else (pending invitee, outsider) -> not_found
    if v_profile.creator_id <> p_actor_id then
      if exists (select 1 from public.profile_members m
                  where m.profile_id = p_profile_id and m.user_id = p_actor_id) then
        raise exception 'not_allowed';
      end if;
      raise exception 'not_found';
    end if;
    if v_profile.version <> p_expected_version then
      raise exception 'stale_record';
    end if;

    -- step 1 (invitations second, as in request_profile_deletion), then hide the profile;
    -- family_profiles_before_write raises the version once
    update public.profile_invitations i
       set status = 'cancelled'
     where i.profile_id = p_profile_id
       and i.status = 'pending';
    update public.family_profiles p
       set deletion_pending = true
     where p.id = p_profile_id;
  else
    -- retry: a pending profile is invisible to everyone, so only its creator may continue, with the
    -- version the deletion was confirmed from (marking it pending raised the version once; nothing
    -- else can change a pending profile: every RPC refuses it through lock_profile_for_change)
    if v_profile.creator_id <> p_actor_id then
      raise exception 'not_found';
    end if;
    if v_profile.version - 1 <> p_expected_version then
      raise exception 'stale_record';
    end if;
  end if;

  v_result := public.retire_profile_storage(p_profile_id);
  return v_result || jsonb_build_object('resumed', v_resumed);
end;
$$;

comment on function public.begin_profile_deletion(uuid, uuid, integer) is
  'Service role only (delete-profile Edge Function). Creator only. Marks the profile and its documents pending, retires a batch of its file names and returns the objects to remove. Retry: pending + version - 1.';

-- -----------------------------------------------------------------------------
-- 4. resume_profile_deletion (operator, service role, no actor)
--    Continues a deletion that was already confirmed (profile pending); never starts one.
-- -----------------------------------------------------------------------------
create function public.resume_profile_deletion(p_profile_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.family_profiles;
begin
  if p_profile_id is null then
    raise exception 'validation:Choose a profile.';
  end if;
  select p.* into v_profile
    from public.family_profiles p
   where p.id = p_profile_id
     for update;
  if not found then
    raise exception 'not_found';
  end if;
  if not v_profile.deletion_pending then
    raise exception 'not_allowed';
  end if;
  return public.retire_profile_storage(p_profile_id) || jsonb_build_object('resumed', true);
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. finish_profile_deletion (Edge Function or operator)
--    Deletes the profile row only when it is pending and none of its names needs work any more
--    (no object left, every name retired). Idempotent: a profile already gone -> 'already_deleted'.
-- -----------------------------------------------------------------------------
create function public.finish_profile_deletion(p_profile_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.family_profiles;
begin
  if p_profile_id is null then
    raise exception 'validation:Choose a profile.';
  end if;

  select p.* into v_profile
    from public.family_profiles p
   where p.id = p_profile_id
     for update;
  if not found then
    return 'already_deleted';
  end if;
  if not v_profile.deletion_pending then
    -- never deletes a live profile, whatever the caller sends
    raise exception 'not_allowed';
  end if;
  if exists (select 1 from public.profile_storage_work(p_profile_id)) then
    raise exception 'storage_object_present';
  end if;

  -- members, invitations, documents (and prescriptions, appointments, ... of other modules) go
  -- through their ON DELETE CASCADE foreign keys; the retired-path digests stay.
  delete from public.family_profiles p
   where p.id = p_profile_id
     and p.deletion_pending;

  return 'deleted';
end;
$$;

comment on function public.finish_profile_deletion(uuid) is
  'Service role only. Deletes a deletion_pending profile once none of its files is left or un-retired; returns deleted or already_deleted.';

-- -----------------------------------------------------------------------------
-- 6. Interrupted profile deletions, for the operator (read only)
-- -----------------------------------------------------------------------------
create function public.list_stalled_profile_deletions(p_min_age interval default interval '15 minutes')
returns table (profile_id uuid, pending_since timestamptz, document_count bigint, objects_present bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id,
         p.updated_at,
         (select count(*) from public.medical_documents d where d.profile_id = p.id),
         (select count(*) from storage.objects o
           where o.bucket_id = 'medical-documents' and o.name like p.id::text || '/%')
    from public.family_profiles p
   where p.deletion_pending
     and p.updated_at < now() - greatest(coalesce(p_min_age, interval '15 minutes'), interval '5 minutes')
   order by p.updated_at;
$$;

-- -----------------------------------------------------------------------------
-- 6b. Upload guard (Mohab's check 1): an upload into a profile's folder takes a key-share lock on
--     the profile row and is refused when the profile is pending deletion or gone.
--     The upload policy checks has_profile_access without locking, so without this an upload whose
--     check passed just before finish_profile_deletion could still commit afterwards and leave an
--     object in the folder of a deleted profile. With it, either:
--       - the upload commits first -> finish (FOR UPDATE on the profile) waits for it, then sees the
--         object and refuses with storage_object_present (503, the same request finishes), or
--       - begin/finish commits first -> the upload's lock re-reads the row: pending or deleted -> refused.
--     Lock order profile -> path, the same as everywhere else: this trigger is named so it fires
--     before Mohab's medical_document_check_storage_path (path lock); triggers fire in name order.
--     A folder that is not a canonical uuid is left to the upload policy (which refuses it), so the
--     error for invalid names does not change. Refusal uses SQLSTATE 42501, the same as the policy.
-- -----------------------------------------------------------------------------
create function public.tg_medical_document_profile_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_folder  text;
  v_pending boolean;
begin
  if new.bucket_id is distinct from 'medical-documents' then
    return new;
  end if;
  v_folder := split_part(new.name, '/', 1);
  if v_folder !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return new;
  end if;

  select p.deletion_pending into v_pending
    from public.family_profiles p
   where p.id = v_folder::uuid
     for key share;
  if not found or v_pending then
    raise exception using errcode = '42501', message = 'not_allowed',
      detail = 'The profile is being deleted or no longer exists.';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_medical_document_profile_guard() from public, anon, authenticated, service_role;

create trigger medical_document_a_profile_guard
before insert or update of bucket_id, name on storage.objects
for each row execute function public.tg_medical_document_profile_guard();

-- -----------------------------------------------------------------------------
-- 6c. Recovery for the creator (Mohab's check 2): a pending profile is invisible to everyone, so
--     after an interrupted deletion (503, app closed or restarted) the creator could not find it to
--     send the same request again. This lists the creator's own unfinished deletions with the version
--     to send (the confirmed version = pending - 1). It never starts a deletion and changes nothing.
-- -----------------------------------------------------------------------------
create function public.list_my_unfinished_profile_deletions()
returns table (profile_id uuid, name text, expected_version integer)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.name, p.version - 1
    from public.family_profiles p
   where p.deletion_pending
     and p.creator_id = (select auth.uid())
   order by p.updated_at;
$$;
revoke all on function public.list_my_unfinished_profile_deletions() from public, anon;
grant execute on function public.list_my_unfinished_profile_deletions() to authenticated;

-- -----------------------------------------------------------------------------
-- 7. Privileges: service role only; the two internal functions are callable by nobody
--    (the functions above run as their owner and call them directly).
-- -----------------------------------------------------------------------------
revoke all on function public.profile_storage_work(uuid)                     from public, anon, authenticated, service_role;
revoke all on function public.retire_profile_storage(uuid, integer)          from public, anon, authenticated, service_role;
revoke all on function public.begin_profile_deletion(uuid, uuid, integer)    from public, anon, authenticated;
revoke all on function public.resume_profile_deletion(uuid)                  from public, anon, authenticated;
revoke all on function public.finish_profile_deletion(uuid)                  from public, anon, authenticated;
revoke all on function public.list_stalled_profile_deletions(interval)       from public, anon, authenticated;

grant execute on function public.begin_profile_deletion(uuid, uuid, integer) to service_role;
grant execute on function public.resume_profile_deletion(uuid)               to service_role;
grant execute on function public.finish_profile_deletion(uuid)               to service_role;
grant execute on function public.list_stalled_profile_deletions(interval)    to service_role;

-- -----------------------------------------------------------------------------
-- 8. Post-checks (the migration rolls back if any fails)
-- -----------------------------------------------------------------------------
do $$
declare
  v_fn text;
begin
  -- clients still cannot delete or update profiles directly
  if has_table_privilege('authenticated', 'public.family_profiles', 'DELETE')
     or has_table_privilege('anon', 'public.family_profiles', 'DELETE') then
    raise exception 'profile deletion step 2: clients must not have DELETE on family_profiles';
  end if;

  -- finish deletes the profile row: every foreign key to family_profiles must cascade (HANDOFF §7),
  -- otherwise the deletion would stay pending forever. Checked again here for the tables that exist now.
  if exists (select 1 from pg_constraint c
              where c.contype = 'f'
                and c.confrelid = 'public.family_profiles'::regclass
                and c.confdeltype <> 'c') then
    raise exception 'profile deletion step 2: a foreign key to family_profiles is not ON DELETE CASCADE';
  end if;

  foreach v_fn in array array[
    'public.begin_profile_deletion(uuid, uuid, integer)',
    'public.resume_profile_deletion(uuid)',
    'public.finish_profile_deletion(uuid)',
    'public.list_stalled_profile_deletions(interval)'
  ] loop
    if has_function_privilege('anon', v_fn, 'execute')
       or has_function_privilege('authenticated', v_fn, 'execute') then
      raise exception 'profile deletion step 2: % must not be executable by clients', v_fn;
    end if;
    if not has_function_privilege('service_role', v_fn, 'execute') then
      raise exception 'profile deletion step 2: % must be executable by service_role', v_fn;
    end if;
  end loop;

  if not exists (select 1 from pg_trigger t
                  where t.tgrelid = 'storage.objects'::regclass
                    and t.tgname = 'medical_document_a_profile_guard' and not t.tgisinternal)
     or 'medical_document_a_profile_guard' >= 'medical_document_check_storage_path' then
    raise exception 'profile deletion step 2: the upload guard must exist and fire before the path check';
  end if;
  if has_function_privilege('anon', 'public.list_my_unfinished_profile_deletions()', 'execute')
     or not has_function_privilege('authenticated', 'public.list_my_unfinished_profile_deletions()', 'execute') then
    raise exception 'profile deletion step 2: list_my_unfinished_profile_deletions must be for signed-in users only';
  end if;

  foreach v_fn in array array[
    'public.profile_storage_work(uuid)',
    'public.retire_profile_storage(uuid, integer)'
  ] loop
    if has_function_privilege('anon', v_fn, 'execute')
       or has_function_privilege('authenticated', v_fn, 'execute')
       or has_function_privilege('service_role', v_fn, 'execute') then
      raise exception 'profile deletion step 2: internal % must not be executable by any API role', v_fn;
    end if;
  end loop;
end;
$$;
