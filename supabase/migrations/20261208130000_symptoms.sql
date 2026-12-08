-- FR10: symptom diary. Follows the shared module contract in supabase/HANDOFF.md section 7.
-- Run after 20261202000100_shared_helpers_and_membership_rpcs.sql.

create table public.symptoms (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.family_profiles (id) on delete cascade,
  name text not null check (btrim(name) <> '' and char_length(name) <= 100),
  severity smallint not null check (severity between 1 and 10),
  started_at timestamptz not null,
  duration_minutes integer not null check (duration_minutes between 0 and 44640),
  notes text check (char_length(notes) <= 500),
  body_area text check (body_area in ('head', 'neck', 'chest', 'abdomen', 'upper-back', 'lower-back',
                                      'left-arm', 'right-arm', 'left-leg', 'right-leg')),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index symptoms_profile_started_idx on public.symptoms (profile_id, started_at desc);

create trigger symptoms_10_insert_defaults before insert on public.symptoms
  for each row execute function public.tg_set_insert_defaults();
create trigger symptoms_20_protect_columns before update on public.symptoms
  for each row execute function public.tg_protect_columns();
create trigger symptoms_30_bump_version before update on public.symptoms
  for each row execute function public.tg_bump_version();

-- Row-level security: only people with access to the profile can read or add its entries.
alter table public.symptoms enable row level security;

create policy symptoms_select on public.symptoms
  for select to authenticated
  using (public.has_profile_access(profile_id));

create policy symptoms_insert on public.symptoms
  for insert to authenticated
  with check (public.has_profile_access(profile_id));

-- No direct changes or deletions from the app: they go through the functions below.
revoke all on public.symptoms from anon;
revoke update, delete, truncate, references, trigger on public.symptoms from authenticated;
grant select, insert on public.symptoms to authenticated;

create function public.update_symptom(
  p_profile_id uuid,
  p_symptom_id uuid,
  p_expected_version integer,
  p_name text,
  p_severity integer,
  p_started_at timestamptz,
  p_duration_minutes integer,
  p_notes text,
  p_body_area text
)
returns public.symptoms
language plpgsql security definer set search_path = ''
as $$
declare
  v_symptom public.symptoms;
begin
  perform public.require_version(p_expected_version);
  perform public.lock_profile_for_change(p_profile_id);   -- profile first, then the record
  select * into v_symptom from public.symptoms
    where id = p_symptom_id and profile_id = p_profile_id for update;
  if not found or v_symptom.version <> p_expected_version then
    raise exception 'stale_record';
  end if;
  if p_name is null or btrim(p_name) = '' or p_severity is null or p_started_at is null or p_duration_minutes is null then
    raise exception 'validation:Enter a name, severity, date and duration.';
  end if;

  update public.symptoms
  set name = btrim(p_name), severity = p_severity, started_at = p_started_at,
      duration_minutes = p_duration_minutes, notes = nullif(btrim(p_notes), ''), body_area = p_body_area
  where id = p_symptom_id
  returning * into v_symptom;
  return v_symptom;
end;
$$;

create function public.delete_symptom(p_profile_id uuid, p_symptom_id uuid, p_expected_version integer)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_symptom public.symptoms;
begin
  perform public.require_version(p_expected_version);
  perform public.lock_profile_for_change(p_profile_id);
  select * into v_symptom from public.symptoms
    where id = p_symptom_id and profile_id = p_profile_id for update;
  if not found or v_symptom.version <> p_expected_version then
    raise exception 'stale_record';
  end if;
  delete from public.symptoms where id = p_symptom_id;
end;
$$;

revoke all on function public.update_symptom(uuid, uuid, integer, text, integer, timestamptz, integer, text, text) from public, anon;
revoke all on function public.delete_symptom(uuid, uuid, integer) from public, anon;
grant execute on function public.update_symptom(uuid, uuid, integer, text, integer, timestamptz, integer, text, text) to authenticated;
grant execute on function public.delete_symptom(uuid, uuid, integer) to authenticated;
