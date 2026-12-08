-- Mohab: health_measurements Supabase integration. Requires Daniel's profiles and shared helpers.
create table public.health_measurements (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.family_profiles(id) on delete cascade,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  measurement_type text not null,
  measured_at timestamptz not null check (isfinite(measured_at)),
  value numeric check (value > 0 and value < 'Infinity'::numeric),
  systolic integer check (systolic > 0),
  diastolic integer check (diastolic > 0),
  unit text not null,
  constraint health_measurements_reading_check check (
    (measurement_type = 'blood_pressure' and value is null and systolic is not null
      and diastolic is not null and unit = 'mmHg')
    or (measurement_type = 'blood_glucose' and value is not null and systolic is null
      and diastolic is null and unit in ('mg/dL', 'mmol/L'))
    or (measurement_type = 'weight' and value is not null and systolic is null
      and diastolic is null and unit in ('kg', 'lb'))
  )
);

create index health_measurements_profile_date_idx on public.health_measurements (profile_id, measured_at desc);

alter table public.health_measurements enable row level security;
revoke all on table public.health_measurements from public, anon, authenticated;
grant select on table public.health_measurements to authenticated;
grant insert (profile_id, measurement_type, measured_at, value, systolic, diastolic, unit)
  on table public.health_measurements to authenticated;

create policy "health_measurements: read with access" on public.health_measurements
  for select to authenticated using ((select public.has_profile_access(profile_id)));
create policy "health_measurements: add with access" on public.health_measurements
  for insert to authenticated with check ((select public.has_profile_access(profile_id)));

-- Serialize inserts with profile deletion and membership changes.
create function public.tg_health_measurements_check_profile()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.lock_profile_for_change(new.profile_id);
  return new;
end;
$$;

create trigger health_measurements_10_insert_defaults before insert on public.health_measurements
  for each row execute function public.tg_set_insert_defaults();
create trigger health_measurements_15_check_profile before insert on public.health_measurements
  for each row execute function public.tg_health_measurements_check_profile();
create trigger health_measurements_20_protect_columns before update on public.health_measurements
  for each row execute function public.tg_protect_columns();
create trigger health_measurements_30_bump_version before update on public.health_measurements
  for each row execute function public.tg_bump_version();

-- Check access before taking a lock, then re-check under Daniel's profile lock.
-- A missing record and a lost membership use the same stale-record response.
create function public.lock_measurement_profile_for_change(p_measurement_id uuid)
returns uuid
language plpgsql set search_path = ''
as $$
declare
  v_profile_id uuid;
begin
  select r.profile_id into v_profile_id
    from public.health_measurements r
    where r.id = p_measurement_id and public.has_profile_access(r.profile_id);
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

create function public.update_measurement(
  p_measurement_id uuid,
  p_expected_version integer,
  p_measurement_type text,
  p_measured_at timestamptz,
  p_value numeric,
  p_systolic integer,
  p_diastolic integer,
  p_unit text
)
returns public.health_measurements
language plpgsql security definer set search_path = ''
as $$
declare
  v_profile_id uuid;
  v_row public.health_measurements;
begin
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  perform public.require_version(p_expected_version);
  v_profile_id := public.lock_measurement_profile_for_change(p_measurement_id);

  update public.health_measurements r
    set measurement_type = p_measurement_type,
        measured_at = p_measured_at,
        value = p_value,
        systolic = p_systolic,
        diastolic = p_diastolic,
        unit = p_unit
    where r.id = p_measurement_id and r.profile_id = v_profile_id and r.version = p_expected_version
    returning r.* into v_row;
  if not found then
    raise exception 'stale_record';
  end if;
  return v_row;
end;
$$;

create function public.delete_measurement(p_measurement_id uuid, p_expected_version integer)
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
  v_profile_id := public.lock_measurement_profile_for_change(p_measurement_id);

  delete from public.health_measurements r
    where r.id = p_measurement_id and r.profile_id = v_profile_id and r.version = p_expected_version;
  if not found then
    raise exception 'stale_record';
  end if;
end;
$$;

revoke all on function public.tg_health_measurements_check_profile() from public, anon, authenticated;
revoke all on function public.lock_measurement_profile_for_change(uuid) from public, anon, authenticated;
revoke all on function public.update_measurement(uuid, integer, text, timestamptz, numeric, integer, integer, text) from public, anon, authenticated;
revoke all on function public.delete_measurement(uuid, integer) from public, anon, authenticated;
grant execute on function public.update_measurement(uuid, integer, text, timestamptz, numeric, integer, integer, text) to authenticated;
grant execute on function public.delete_measurement(uuid, integer) to authenticated;
