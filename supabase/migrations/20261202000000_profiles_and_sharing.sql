-- MediFamily Phase 2: accounts, family profiles (FR01), health information (FR02)
-- and sharing (FR09). Follows docs/MediFamily_Data_Storage_Plan.
--
-- Run once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- (Only after the team review; not on the shared database yet.)
--
-- Design rules:
--   * The app may read and insert profiles directly, but every change to an existing
--     profile or invitation goes through a server function that checks the caller's
--     permission and the expected record version in one locked step.
--   * A profile marked deletion_pending is invisible and unchangeable for everyone.
--   * Other modules reuse public.has_profile_access(profile_id) in their own row-level
--     security rules and add "references public.family_profiles (id) on delete cascade".
--
-- Errors raised for the app (see src/repositories/supabase/supabaseErrors.ts):
--   'stale_record', 'not_allowed', 'not_found', or 'validation:<message for the user>'.
-- A caller without access always gets 'not_found', so record details are never revealed.


-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.family_profiles (
  id uuid primary key default gen_random_uuid(),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- restrict: an account that still created profiles cannot be deleted by accident
  creator_id uuid not null default auth.uid() references auth.users (id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  date_of_birth date not null check (date_of_birth >= date '1900-01-01'),
  blood_type text check (blood_type in ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')),
  allergies text,
  medical_conditions text,
  past_surgeries text,
  emergency_contacts jsonb not null default '[]'::jsonb check (jsonb_typeof(emergency_contacts) = 'array'),
  time_zone text not null default 'UTC',
  deletion_pending boolean not null default false
);

-- Accepted shared members only; the creator is family_profiles.creator_id.
create table public.profile_members (
  profile_id uuid not null references public.family_profiles (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (profile_id, user_id)
);

create table public.profile_invitations (
  id uuid primary key default gen_random_uuid(),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  profile_id uuid not null references public.family_profiles (id) on delete cascade,
  recipient_user_id uuid not null references auth.users (id) on delete cascade,
  recipient_email text not null,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  profile_name text not null,
  inviter_email text not null
);

-- At most one pending invitation per profile and person.
create unique index profile_invitations_one_pending
  on public.profile_invitations (profile_id, recipient_user_id)
  where status = 'pending';

create index profile_members_user_idx on public.profile_members (user_id);
create index profile_invitations_recipient_idx on public.profile_invitations (recipient_user_id) where status = 'pending';


-- ---------------------------------------------------------------------------
-- Access helpers (shared with the other modules)
-- security definer so they can be used inside row-level security rules without recursion.
-- All of them treat a profile pending deletion as inaccessible.
-- ---------------------------------------------------------------------------

create function public.is_profile_creator(p_profile_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.family_profiles
    where id = p_profile_id and creator_id = (select auth.uid()) and not deletion_pending
  );
$$;

create function public.is_profile_member(p_profile_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.profile_members m
    join public.family_profiles p on p.id = m.profile_id
    where m.profile_id = p_profile_id and m.user_id = (select auth.uid()) and not p.deletion_pending
  );
$$;

create function public.has_profile_access(p_profile_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.is_profile_creator(p_profile_id) or public.is_profile_member(p_profile_id);
$$;

-- For invitation recipients only: true when the caller has an invitation to this profile and
-- the profile is not pending deletion. Unrelated users always get false, so it cannot be
-- used to discover whether a profile exists.
create function public.is_invited_profile_active(p_profile_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.profile_invitations i
    join public.family_profiles p on p.id = i.profile_id
    where i.profile_id = p_profile_id
      and i.recipient_user_id = (select auth.uid())
      and not p.deletion_pending
  );
$$;

-- Rejects a missing or impossible expected version before any record is looked at.
create function public.require_version(p_expected_version integer)
returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'validation:A valid record version is required. Reload and try again.';
  end if;
end;
$$;


-- ---------------------------------------------------------------------------
-- Rules checked on every save: the database controls ids, versions, times and status
-- ---------------------------------------------------------------------------

create function public.family_profiles_before_write()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  contact jsonb;
begin
  if tg_op = 'INSERT' then
    if auth.uid() is null then
      raise exception 'not_allowed';
    end if;
    if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.time_zone) then
      raise exception 'validation:The device time zone is not recognised.';
    end if;
    new.creator_id := auth.uid();
    new.version := 1;
    new.created_at := now();
    new.deletion_pending := false;
  else
    -- set only by the database: never changed through an edit
    new.id := old.id;
    new.creator_id := old.creator_id;
    new.time_zone := old.time_zone;
    new.created_at := old.created_at;
    new.version := old.version + 1;
    -- once requested, deletion cannot be undone by an edit
    new.deletion_pending := old.deletion_pending or new.deletion_pending;
  end if;
  new.updated_at := now();

  if new.date_of_birth > current_date then
    raise exception 'validation:The date of birth cannot be in the future.';
  end if;

  -- Same rules as validateEmergencyContact / validatePhone in src/models/validation.ts:
  -- each contact is {"name": text, "phone": text} and nothing else; the name is not blank;
  -- the phone uses only digits, spaces, + - ( ) (an optional + first) and has 6-15 digits.
  for contact in select * from jsonb_array_elements(new.emergency_contacts) loop
    if jsonb_typeof(contact) <> 'object'
      or jsonb_typeof(contact -> 'name') is distinct from 'string'
      or jsonb_typeof(contact -> 'phone') is distinct from 'string'
      or exists (select 1 from jsonb_object_keys(contact) as k where k not in ('name', 'phone')) then
      raise exception 'validation:Every emergency contact needs a name and a telephone number.';
    end if;
    if btrim(contact ->> 'name') = '' then
      raise exception 'validation:Every emergency contact needs a name.';
    end if;
    if btrim(contact ->> 'phone') !~ '^\+?[0-9[:space:]()-]+$'
      or char_length(regexp_replace(contact ->> 'phone', '[^0-9]', '', 'g')) not between 6 and 15 then
      raise exception 'validation:Enter a valid telephone number for every emergency contact.';
    end if;
  end loop;

  return new;
end;
$$;

create trigger family_profiles_before_write
  before insert or update on public.family_profiles
  for each row execute function public.family_profiles_before_write();

create function public.profile_invitations_before_update()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.id := old.id;
  new.profile_id := old.profile_id;
  new.recipient_user_id := old.recipient_user_id;
  new.created_at := old.created_at;
  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end;
$$;

create trigger profile_invitations_before_update
  before update on public.profile_invitations
  for each row execute function public.profile_invitations_before_update();


-- ---------------------------------------------------------------------------
-- Table permissions: the app can read, create profiles, and remove memberships.
-- Every other change goes through the server functions below.
-- ---------------------------------------------------------------------------

revoke all on table public.family_profiles, public.profile_members, public.profile_invitations from anon, public;
revoke update, delete, truncate, references, trigger on table public.family_profiles from authenticated;
revoke insert, update, delete, truncate, references, trigger on table public.profile_invitations from authenticated;
revoke insert, update, truncate, references, trigger on table public.profile_members from authenticated;

grant select, insert on table public.family_profiles to authenticated;
grant select on table public.profile_invitations to authenticated;
grant select, delete on table public.profile_members to authenticated;


-- ---------------------------------------------------------------------------
-- Row-level security: the database itself decides who can see what
-- ---------------------------------------------------------------------------

alter table public.family_profiles enable row level security;
alter table public.profile_members enable row level security;
alter table public.profile_invitations enable row level security;

-- The creator is checked on the row itself (not through has_profile_access) so a profile
-- that was just inserted can be read back in the same request.
create policy "profiles: read with access" on public.family_profiles
  for select to authenticated
  using (not deletion_pending and (creator_id = (select auth.uid()) or public.is_profile_member(id)));

create policy "profiles: create own" on public.family_profiles
  for insert to authenticated
  with check (creator_id = (select auth.uid()) and not deletion_pending);

create policy "members: read with access" on public.profile_members
  for select to authenticated using (public.has_profile_access(profile_id));

-- The creator removes a member, or a member removes themself (leave).
create policy "members: creator revokes or member leaves" on public.profile_members
  for delete to authenticated
  using (
    public.is_profile_creator(profile_id)
    or (user_id = (select auth.uid()) and public.is_profile_member(profile_id))
  );

-- The recipient sees their own invitations to active profiles; the creator sees the profile's.
create policy "invitations: recipient or creator reads" on public.profile_invitations
  for select to authenticated
  using (
    (recipient_user_id = (select auth.uid()) and public.is_invited_profile_active(profile_id))
    or public.is_profile_creator(profile_id)
  );


-- ---------------------------------------------------------------------------
-- Profile changes (FR01, FR02): permission + version check + update in one locked step
-- ---------------------------------------------------------------------------

-- Locks the profile row and returns it if the caller may change it; otherwise 'not_found'.
create function public.lock_profile_for_change(p_profile_id uuid)
returns public.family_profiles
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile public.family_profiles;
begin
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  select * into v_profile from public.family_profiles where id = p_profile_id for update;
  if v_profile.id is null or v_profile.deletion_pending or not public.has_profile_access(p_profile_id) then
    raise exception 'not_found';
  end if;
  return v_profile;
end;
$$;

create function public.update_profile_basic(
  p_profile_id uuid,
  p_expected_version integer,
  p_name text,
  p_date_of_birth date
)
returns public.family_profiles
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile public.family_profiles;
begin
  perform public.require_version(p_expected_version);
  v_profile := public.lock_profile_for_change(p_profile_id);
  if v_profile.version <> p_expected_version then
    raise exception 'stale_record';
  end if;
  if p_name is null or btrim(p_name) = '' or p_date_of_birth is null then
    raise exception 'validation:Enter a name and a date of birth.';
  end if;

  update public.family_profiles
  set name = btrim(p_name), date_of_birth = p_date_of_birth
  where id = p_profile_id
  returning * into v_profile;
  return v_profile;
end;
$$;

create function public.update_profile_health(
  p_profile_id uuid,
  p_expected_version integer,
  p_blood_type text,
  p_allergies text,
  p_medical_conditions text,
  p_past_surgeries text,
  p_emergency_contacts jsonb
)
returns public.family_profiles
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile public.family_profiles;
begin
  perform public.require_version(p_expected_version);
  v_profile := public.lock_profile_for_change(p_profile_id);
  if v_profile.version <> p_expected_version then
    raise exception 'stale_record';
  end if;

  -- blank text is stored as null ("not recorded"), never as "none"
  update public.family_profiles
  set blood_type = nullif(btrim(p_blood_type), ''),
      allergies = nullif(btrim(p_allergies), ''),
      medical_conditions = nullif(btrim(p_medical_conditions), ''),
      past_surgeries = nullif(btrim(p_past_surgeries), ''),
      emergency_contacts = coalesce(p_emergency_contacts, '[]'::jsonb)
  where id = p_profile_id
  returning * into v_profile;
  return v_profile;
end;
$$;

-- Creator only. Step 1 of profile deletion: hides the profile from everyone at once and
-- blocks all further reads, writes, invitations and memberships.
-- NOT YET COMPLETE: step 2 (removing the stored files from Storage, then deleting the row so
-- its records cascade) must run server-side and will be added with the medical documents
-- module. Until then the data stays in the database, marked deletion_pending.
create function public.request_profile_deletion(p_profile_id uuid, p_expected_version integer)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile public.family_profiles;
begin
  perform public.require_version(p_expected_version);
  v_profile := public.lock_profile_for_change(p_profile_id);
  if v_profile.creator_id <> auth.uid() then
    raise exception 'not_allowed';
  end if;
  if v_profile.version <> p_expected_version then
    raise exception 'stale_record';
  end if;

  -- lock order: the profile is already locked above, invitations come second
  update public.profile_invitations set status = 'cancelled'
  where profile_id = p_profile_id and status = 'pending';

  update public.family_profiles set deletion_pending = true where id = p_profile_id;
end;
$$;


-- ---------------------------------------------------------------------------
-- Sharing (FR09)
-- ---------------------------------------------------------------------------

-- Creator only. Turns an exact email into a registered account and creates one pending invitation.
create function public.invite_by_email(p_profile_id uuid, p_email text)
returns public.profile_invitations
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile public.family_profiles;
  v_recipient_id uuid;
  v_recipient_email text;
  v_inviter_email text;
  v_invitation public.profile_invitations;
begin
  v_profile := public.lock_profile_for_change(p_profile_id);
  if v_profile.creator_id <> auth.uid() then
    raise exception 'not_allowed';
  end if;

  select id, email into v_recipient_id, v_recipient_email
  from auth.users where lower(email) = lower(btrim(coalesce(p_email, '')));
  if v_recipient_id is null then
    raise exception 'validation:No registered account uses this email address.';
  end if;
  if v_recipient_id = v_profile.creator_id then
    raise exception 'validation:You already own this profile.';
  end if;
  if exists (select 1 from public.profile_members where profile_id = p_profile_id and user_id = v_recipient_id) then
    raise exception 'validation:This person already has access to the profile.';
  end if;
  if exists (
    select 1 from public.profile_invitations
    where profile_id = p_profile_id and recipient_user_id = v_recipient_id and status = 'pending'
  ) then
    raise exception 'validation:This person already has a pending invitation.';
  end if;

  select email into v_inviter_email from auth.users where id = auth.uid();

  insert into public.profile_invitations (profile_id, recipient_user_id, recipient_email, profile_name, inviter_email)
  values (p_profile_id, v_recipient_id, v_recipient_email, v_profile.name, v_inviter_email)
  returning * into v_invitation;

  return v_invitation;
end;
$$;

-- Recipient only. Accepting adds a membership to the existing profile; it never copies it.
create function public.respond_to_invitation(p_invitation_id uuid, p_expected_version integer, p_accept boolean)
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
  -- (request_profile_deletion locks the profile, then updates its invitations.)
  select deletion_pending into v_profile_pending
  from public.family_profiles where id = v_profile_id
  for share;
  select * into v_invitation from public.profile_invitations where id = p_invitation_id for update;

  -- check again now that both rows are locked
  if v_invitation.id is null or v_invitation.recipient_user_id <> auth.uid() then
    raise exception 'not_found';
  end if;
  if v_invitation.status <> 'pending' or v_invitation.version <> p_expected_version then
    raise exception 'stale_record';
  end if;

  if p_accept then
    -- the profile is gone or pending deletion: accepting must not grant access
    if v_profile_pending is distinct from false then
      raise exception 'not_found';
    end if;
    insert into public.profile_members (profile_id, user_id)
    values (v_invitation.profile_id, auth.uid())
    on conflict do nothing;
  end if;

  update public.profile_invitations
  set status = case when p_accept then 'accepted' else 'declined' end
  where id = p_invitation_id;
end;
$$;

-- Creator only. Cancels a pending invitation.
create function public.cancel_invitation(p_invitation_id uuid, p_expected_version integer)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile_id uuid;
  v_invitation public.profile_invitations;
begin
  perform public.require_version(p_expected_version);
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;

  select profile_id into v_profile_id from public.profile_invitations where id = p_invitation_id;
  if v_profile_id is null or not public.is_profile_creator(v_profile_id) then
    raise exception 'not_found';
  end if;

  -- same lock order: profile first, then the invitation
  perform 1 from public.family_profiles where id = v_profile_id for share;
  select * into v_invitation from public.profile_invitations where id = p_invitation_id for update;

  -- check again now that both rows are locked
  if v_invitation.id is null or not public.is_profile_creator(v_invitation.profile_id) then
    raise exception 'not_found';
  end if;
  if v_invitation.status <> 'pending' or v_invitation.version <> p_expected_version then
    raise exception 'stale_record';
  end if;

  update public.profile_invitations set status = 'cancelled' where id = p_invitation_id;
end;
$$;

-- Anyone with access. Shared members with their emails (emails live in auth.users).
create function public.list_profile_members(p_profile_id uuid)
returns table (profile_id uuid, user_id uuid, email text, joined_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.has_profile_access(p_profile_id) then
    raise exception 'not_found';
  end if;
  return query
    select m.profile_id, m.user_id, u.email::text, m.joined_at
    from public.profile_members m
    join auth.users u on u.id = m.user_id
    where m.profile_id = p_profile_id
    order by m.joined_at;
end;
$$;


-- ---------------------------------------------------------------------------
-- Function permissions: signed-in users only
-- ---------------------------------------------------------------------------

revoke all on function public.is_profile_creator(uuid) from public, anon;
revoke all on function public.is_profile_member(uuid) from public, anon;
revoke all on function public.has_profile_access(uuid) from public, anon;
revoke all on function public.is_invited_profile_active(uuid) from public, anon;
revoke all on function public.require_version(integer) from public, anon;
revoke all on function public.lock_profile_for_change(uuid) from public, anon, authenticated;
revoke all on function public.update_profile_basic(uuid, integer, text, date) from public, anon;
revoke all on function public.update_profile_health(uuid, integer, text, text, text, text, jsonb) from public, anon;
revoke all on function public.request_profile_deletion(uuid, integer) from public, anon;
revoke all on function public.invite_by_email(uuid, text) from public, anon;
revoke all on function public.respond_to_invitation(uuid, integer, boolean) from public, anon;
revoke all on function public.cancel_invitation(uuid, integer) from public, anon;
revoke all on function public.list_profile_members(uuid) from public, anon;

grant execute on function public.is_profile_creator(uuid) to authenticated;
grant execute on function public.is_profile_member(uuid) to authenticated;
grant execute on function public.has_profile_access(uuid) to authenticated;
grant execute on function public.is_invited_profile_active(uuid) to authenticated;
grant execute on function public.require_version(integer) to authenticated;
grant execute on function public.update_profile_basic(uuid, integer, text, date) to authenticated;
grant execute on function public.update_profile_health(uuid, integer, text, text, text, text, jsonb) to authenticated;
grant execute on function public.request_profile_deletion(uuid, integer) to authenticated;
grant execute on function public.invite_by_email(uuid, text) to authenticated;
grant execute on function public.respond_to_invitation(uuid, integer, boolean) to authenticated;
grant execute on function public.cancel_invitation(uuid, integer) to authenticated;
grant execute on function public.list_profile_members(uuid) to authenticated;
