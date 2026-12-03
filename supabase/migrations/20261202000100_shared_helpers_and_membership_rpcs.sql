-- MediFamily Phase 2, follow-up to 20261202000000_profiles_and_sharing.sql.
--
-- 1. Shared trigger functions for the other modules' tables (appointments, medical_documents,
--    health_measurements, medications, prescriptions, symptoms, ...):
--      public.tg_set_insert_defaults()  before insert
--      public.tg_protect_columns()      before update
--      public.tg_bump_version()         before update
--    They work on any table: each one only touches the columns that table really has.
--    They are NOT attached to family_profiles or profile_invitations, which keep their own
--    triggers (attaching them there would increase the version twice).
-- 2. Membership changes through server functions: leave_profile and revoke_member.
--    The app can no longer DELETE from profile_members directly.
-- 3. respond_to_invitation: a profile pending deletion now always answers 'not_found' (case 31).
--
-- Run once in the Supabase SQL Editor, after 20261202000000_profiles_and_sharing.sql.


-- ---------------------------------------------------------------------------
-- 1. Shared trigger functions
-- ---------------------------------------------------------------------------
-- How a module uses them (example for appointments):
--
--   create trigger appointments_10_insert_defaults before insert on public.appointments
--     for each row execute function public.tg_set_insert_defaults();
--   create trigger appointments_20_protect_columns before update on public.appointments
--     for each row execute function public.tg_protect_columns();
--   create trigger appointments_30_bump_version before update on public.appointments
--     for each row execute function public.tg_bump_version();
--
-- Postgres runs triggers of the same kind in name order, so the 10/20/30 prefixes keep the order fixed.
-- Attach each one once per table: tg_bump_version must be the table's only version trigger.
-- tg_protect_columns accepts extra column names to protect, e.g.
--   execute function public.tg_protect_columns('linked_document_id');

-- Before insert: the database, not the app, decides the version, the timestamps and the
-- deletion flag of a new row.
create function public.tg_set_insert_defaults()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_row jsonb := to_jsonb(new);
  v_set jsonb := '{}'::jsonb;
begin
  if v_row ? 'version' then v_set := v_set || jsonb_build_object('version', 1); end if;
  if v_row ? 'created_at' then v_set := v_set || jsonb_build_object('created_at', now()); end if;
  if v_row ? 'updated_at' then v_set := v_set || jsonb_build_object('updated_at', now()); end if;
  if v_row ? 'deletion_pending' then v_set := v_set || jsonb_build_object('deletion_pending', false); end if;
  if v_set <> '{}'::jsonb then
    new := jsonb_populate_record(new, v_set);
  end if;
  return new;
end;
$$;

-- Before update: columns that must never change after insert keep their old value.
-- Always protected (when the table has them): id, profile_id, created_at, created_by,
-- creator_id, storage_path, original_file_name, mime_type. A deletion_pending flag that is
-- already true stays true. More columns can be passed as trigger arguments.
create function public.tg_protect_columns()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_old jsonb := to_jsonb(old);
  v_keep jsonb := '{}'::jsonb;
  v_column text;
  v_columns text[] := array[
    'id', 'profile_id', 'created_at', 'created_by', 'creator_id',
    'storage_path', 'original_file_name', 'mime_type'
  ] || coalesce(tg_argv::text[], array[]::text[]);
begin
  foreach v_column in array v_columns loop
    if v_old ? v_column then
      v_keep := v_keep || jsonb_build_object(v_column, v_old -> v_column);
    end if;
  end loop;
  if v_old ? 'deletion_pending' and (v_old ->> 'deletion_pending')::boolean then
    v_keep := v_keep || jsonb_build_object('deletion_pending', true);
  end if;
  if v_keep <> '{}'::jsonb then
    new := jsonb_populate_record(new, v_keep);
  end if;
  return new;
end;
$$;

-- Before update: every successful update raises the version by exactly one and sets
-- updated_at. Any version sent by the app is ignored.
create function public.tg_bump_version()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_old jsonb := to_jsonb(old);
  v_set jsonb := '{}'::jsonb;
begin
  if v_old ? 'version' then
    v_set := v_set || jsonb_build_object('version', (v_old ->> 'version')::integer + 1);
  end if;
  if v_old ? 'updated_at' then
    v_set := v_set || jsonb_build_object('updated_at', now());
  end if;
  if v_set <> '{}'::jsonb then
    new := jsonb_populate_record(new, v_set);
  end if;
  return new;
end;
$$;

-- Trigger functions are only run by triggers. Nobody needs to call them directly
-- (Postgres checks EXECUTE when a trigger is created, not when it fires).
revoke all on function public.tg_set_insert_defaults() from public, anon, authenticated;
revoke all on function public.tg_protect_columns() from public, anon, authenticated;
revoke all on function public.tg_bump_version() from public, anon, authenticated;


-- ---------------------------------------------------------------------------
-- 2. Membership changes (FR09) through server functions
-- ---------------------------------------------------------------------------

-- A shared member removes their own access. The creator cannot leave their own profile.
create function public.leave_profile(p_profile_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile public.family_profiles;
begin
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  -- lock order used everywhere: the profile row first, then rows that belong to it
  v_profile := public.lock_profile_for_change(p_profile_id); -- 'not_found' without access
  if v_profile.creator_id = auth.uid() then
    raise exception 'not_allowed';
  end if;

  delete from public.profile_members
  where profile_id = p_profile_id and user_id = auth.uid();
  if not found then
    raise exception 'not_found';
  end if;
end;
$$;

-- Creator only. Removes one shared member's access.
create function public.revoke_member(p_profile_id uuid, p_user_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile public.family_profiles;
begin
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  if p_user_id is null then
    raise exception 'validation:Choose the person whose access should be removed.';
  end if;
  v_profile := public.lock_profile_for_change(p_profile_id); -- 'not_found' without access
  if v_profile.creator_id <> auth.uid() then
    raise exception 'not_allowed';
  end if;
  if p_user_id = v_profile.creator_id then
    raise exception 'validation:The creator''s own access cannot be removed.';
  end if;

  delete from public.profile_members
  where profile_id = p_profile_id and user_id = p_user_id;
  if not found then
    -- already left or already removed by now: the creator still has the profile, so this is
    -- 'stale_record' (reload the list), not 'not_found' (which means the profile is gone)
    raise exception 'stale_record';
  end if;
end;
$$;

revoke all on function public.leave_profile(uuid) from public, anon;
revoke all on function public.revoke_member(uuid, uuid) from public, anon;
grant execute on function public.leave_profile(uuid) to authenticated;
grant execute on function public.revoke_member(uuid, uuid) to authenticated;

-- The app can no longer remove memberships directly; only the two functions above can.
drop policy "members: creator revokes or member leaves" on public.profile_members;
revoke delete on table public.profile_members from authenticated;


-- ---------------------------------------------------------------------------
-- 3. Invitations: same answer for a profile pending deletion (case 31)
-- ---------------------------------------------------------------------------
-- Before: after deletion, accepting an invitation that the deletion had cancelled answered
-- 'stale_record'. Now a profile that is gone or pending deletion is checked first and always
-- answers 'not_found', for accept and decline, like every other profile action.
create or replace function public.respond_to_invitation(p_invitation_id uuid, p_expected_version integer, p_accept boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile_id uuid;
  v_profile_pending boolean;
  v_invitation public.profile_invitations;
begin
  perform public.require_version(p_expected_version);
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  if p_accept is null then
    raise exception 'validation:Choose accept or decline.';
  end if;

  -- someone else's invitation, or none at all: reveal nothing about it
  select profile_id into v_profile_id
  from public.profile_invitations
  where id = p_invitation_id and recipient_user_id = auth.uid();
  if v_profile_id is null then
    raise exception 'not_found';
  end if;

  -- Lock order used everywhere: the profile row first, then invitation rows.
  select deletion_pending into v_profile_pending
  from public.family_profiles where id = v_profile_id
  for share;
  select * into v_invitation from public.profile_invitations where id = p_invitation_id for update;

  -- check again now that both rows are locked
  if v_invitation.id is null or v_invitation.recipient_user_id <> auth.uid() then
    raise exception 'not_found';
  end if;
  -- the profile is gone or pending deletion: same answer as for every other profile action
  if v_profile_pending is distinct from false then
    raise exception 'not_found';
  end if;
  if v_invitation.status <> 'pending' or v_invitation.version <> p_expected_version then
    raise exception 'stale_record';
  end if;

  if p_accept then
    insert into public.profile_members (profile_id, user_id)
    values (v_invitation.profile_id, auth.uid())
    on conflict do nothing;
  end if;

  update public.profile_invitations
  set status = case when p_accept then 'accepted' else 'declined' end
  where id = p_invitation_id;
end;
$$;
-- create or replace keeps the existing grants (authenticated only).
