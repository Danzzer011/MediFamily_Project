-- Mohab: appointments Supabase integration. Requires Daniel's profiles and shared helpers.
create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.family_profiles(id) on delete cascade,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  doctor_name text not null check (char_length(btrim(doctor_name)) between 1 and 100),
  starts_at timestamptz not null check (isfinite(starts_at)),
  location text check (char_length(location) <= 100),
  notes text check (char_length(notes) <= 300),
  status text not null default 'scheduled' check (status in ('scheduled', 'completed', 'cancelled', 'missed'))
);

create index appointments_profile_date_idx on public.appointments (profile_id, starts_at);

alter table public.appointments enable row level security;
revoke all on table public.appointments from public, anon, authenticated;
grant select on table public.appointments to authenticated;
grant insert (profile_id, doctor_name, starts_at, location, notes, status)
  on table public.appointments to authenticated;

create policy "appointments: read with access" on public.appointments
  for select to authenticated using ((select public.has_profile_access(profile_id)));
create policy "appointments: add with access" on public.appointments
  for insert to authenticated with check ((select public.has_profile_access(profile_id)));

-- Serialize inserts with profile deletion and membership changes.
create function public.tg_appointments_check_profile()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.lock_profile_for_change(new.profile_id);
  return new;
end;
$$;

create trigger appointments_10_insert_defaults before insert on public.appointments
  for each row execute function public.tg_set_insert_defaults();
create trigger appointments_15_check_profile before insert on public.appointments
  for each row execute function public.tg_appointments_check_profile();
create trigger appointments_20_protect_columns before update on public.appointments
  for each row execute function public.tg_protect_columns();
create trigger appointments_30_bump_version before update on public.appointments
  for each row execute function public.tg_bump_version();

-- Check access before taking a lock, then re-check under Daniel's profile lock.
-- A missing record and a lost membership use the same stale-record response.
create function public.lock_appointment_profile_for_change(p_appointment_id uuid)
returns uuid
language plpgsql set search_path = ''
as $$
declare
  v_profile_id uuid;
begin
  select r.profile_id into v_profile_id
    from public.appointments r
    where r.id = p_appointment_id and public.has_profile_access(r.profile_id);
  if not found then
    raise exception 'stale_record';
  end if;

  begin
    perform public.lock_profile_for_change(v_profile_id);
  exception when raise_exception then
    if sqlerrm = 'not_found' then
      raise exception 'stale_record';
    end if;
    raise;
  end;
  return v_profile_id;
end;
$$;

create function public.update_appointment(
  p_appointment_id uuid,
  p_expected_version integer,
  p_doctor_name text,
  p_starts_at timestamptz,
  p_location text,
  p_notes text,
  p_status text
)
returns public.appointments
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile_id uuid;
  v_row public.appointments;
begin
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  perform public.require_version(p_expected_version);
  v_profile_id := public.lock_appointment_profile_for_change(p_appointment_id);

  update public.appointments r
    set doctor_name = btrim(p_doctor_name),
        starts_at = p_starts_at,
        location = p_location,
        notes = p_notes,
        status = p_status
    where r.id = p_appointment_id and r.profile_id = v_profile_id and r.version = p_expected_version
    returning r.* into v_row;
  if not found then
    raise exception 'stale_record';
  end if;
  return v_row;
end;
$$;

create function public.delete_appointment(p_appointment_id uuid, p_expected_version integer)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile_id uuid;
begin
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  perform public.require_version(p_expected_version);
  v_profile_id := public.lock_appointment_profile_for_change(p_appointment_id);

  delete from public.appointments r
    where r.id = p_appointment_id and r.profile_id = v_profile_id and r.version = p_expected_version;
  if not found then
    raise exception 'stale_record';
  end if;
end;
$$;

revoke all on function public.tg_appointments_check_profile() from public, anon, authenticated;
revoke all on function public.lock_appointment_profile_for_change(uuid) from public, anon, authenticated;
revoke all on function public.update_appointment(uuid, integer, text, timestamptz, text, text, text) from public, anon, authenticated;
revoke all on function public.delete_appointment(uuid, integer) from public, anon, authenticated;
grant execute on function public.update_appointment(uuid, integer, text, timestamptz, text, text, text) to authenticated;
grant execute on function public.delete_appointment(uuid, integer) to authenticated;
