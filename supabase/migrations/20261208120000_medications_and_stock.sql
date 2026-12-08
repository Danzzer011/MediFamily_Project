-- MediFamily Phase 2: medication schedules (FR03) and medicine stock (FR06). Owner: Mazen.
--
-- DRAFT for team review. Run only after review, once, in the SQL Editor of the TEST project,
-- after 20261202000000_profiles_and_sharing.sql and 20261202000100_shared_helpers_and_membership_rpcs.sql
-- (Daniel). Not applied to any database yet.
--
-- Follows the shared contract (supabase/HANDOFF.md §7):
--   * profile_id references family_profiles on delete cascade; version/created_at/updated_at are
--     set by the shared triggers, never by the app;
--   * row-level security with SELECT and INSERT policies only, using public.has_profile_access();
--   * no direct client UPDATE or DELETE: changes go through the version-checked functions below,
--     which lock the profile row first (public.lock_profile_for_change), then the medication row;
--   * errors for the app: 'stale_record', 'not_allowed', 'not_found', 'validation:<message>'
--     (mapped by src/repositories/supabase/supabaseErrors.ts). A caller without access to the
--     profile always gets 'not_found', so nothing about the profile's records is revealed.
--
-- Same rules as the app (src/models/medicationValidation.ts and src/models/stock.ts):
--   * name 1-100 characters, dosage instructions 1-300 characters (trimmed);
--   * 1-12 distinct daily reminder times, whole minutes (HH:mm), stored sorted;
--   * treatment dates between 1900-01-01 and 2100-12-31, end date blank or not before the start;
--   * stock is either fully recorded (quantity, unit, threshold) or not recorded at all (all null,
--     never 0); amounts 0-100000 with at most 2 decimals; capsules and doses in whole numbers.
--   The refill alert (quantity <= threshold) is calculated by the app and never stored.
--
-- Prescriptions (FR04) come in a later migration, after Mohab's medical_documents table: that
-- migration adds the prescription tables and a BEFORE DELETE trigger on medications that raises
-- the version of prescriptions linked to a deleted medication. This file does not depend on it.


-- ---------------------------------------------------------------------------
-- Reminder-time rule (used by the table check below)
-- ---------------------------------------------------------------------------

-- 1-12 times, no blanks, no duplicates, whole minutes only (the app writes HH:mm).
create function public.medication_reminder_times_ok(p_times time[])
returns boolean
language sql immutable set search_path = ''
as $$
  select p_times is not null
    and cardinality(p_times) between 1 and 12
    and array_position(p_times, null) is null
    and (select count(distinct t) from unnest(p_times) as t) = cardinality(p_times)
    and not exists (select 1 from unnest(p_times) as t where extract(second from t) <> 0);
$$;

revoke all on function public.medication_reminder_times_ok(time[]) from public, anon;
grant execute on function public.medication_reminder_times_ok(time[]) to authenticated;


-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------

create table public.medications (
  id uuid primary key default gen_random_uuid(),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  profile_id uuid not null references public.family_profiles (id) on delete cascade,

  -- FR03 schedule
  name text not null check (char_length(name) between 1 and 100 and name = btrim(name)),
  dosage_instructions text not null
    check (char_length(dosage_instructions) between 1 and 300 and dosage_instructions = btrim(dosage_instructions)),
  reminder_times time[] not null check (public.medication_reminder_times_ok(reminder_times)),
  treatment_start date not null check (treatment_start between date '1900-01-01' and date '2100-12-31'),
  treatment_end date check (treatment_end is null or treatment_end between treatment_start and date '2100-12-31'),

  -- FR06 stock: all three recorded, or all three null ("not recorded", never zero)
  remaining_quantity numeric
    check (remaining_quantity is null or (remaining_quantity between 0 and 100000 and remaining_quantity = round(remaining_quantity, 2))),
  stock_unit text check (stock_unit is null or (char_length(stock_unit) between 1 and 30 and stock_unit = btrim(stock_unit))),
  refill_threshold numeric
    check (refill_threshold is null or (refill_threshold between 0 and 100000 and refill_threshold = round(refill_threshold, 2))),

  constraint medications_stock_all_or_none check (
    (remaining_quantity is null and stock_unit is null and refill_threshold is null)
    or (remaining_quantity is not null and stock_unit is not null and refill_threshold is not null)
  ),
  constraint medications_stock_whole_units check (
    stock_unit is null
    or lower(stock_unit) not in ('capsules', 'doses')
    or (remaining_quantity = trunc(remaining_quantity) and refill_threshold = trunc(refill_threshold))
  ),
  -- target of the composite foreign key from prescription_medicines (same-profile links, later migration)
  constraint medications_id_profile_key unique (id, profile_id)
);

create index medications_profile_idx on public.medications (profile_id, name);


-- ---------------------------------------------------------------------------
-- Triggers: shared ones from Daniel's migration, plus one that tidies the input
-- ---------------------------------------------------------------------------

-- Runs first (05): trims text and stores the reminder times sorted, for inserts and updates alike.
create function public.medications_normalise()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.name := btrim(new.name);
  new.dosage_instructions := btrim(new.dosage_instructions);
  new.stock_unit := nullif(btrim(new.stock_unit), '');
  if new.reminder_times is not null then
    new.reminder_times := (select array_agg(t order by t) from unnest(new.reminder_times) as t);
  end if;
  return new;
end;
$$;

revoke all on function public.medications_normalise() from public, anon, authenticated;

create trigger medications_05_normalise before insert or update on public.medications
  for each row execute function public.medications_normalise();
create trigger medications_10_insert_defaults before insert on public.medications
  for each row execute function public.tg_set_insert_defaults();
create trigger medications_20_protect_columns before update on public.medications
  for each row execute function public.tg_protect_columns();
create trigger medications_30_bump_version before update on public.medications
  for each row execute function public.tg_bump_version();


-- ---------------------------------------------------------------------------
-- Table permissions and row-level security
-- ---------------------------------------------------------------------------

revoke all on table public.medications from anon, public;
revoke update, delete, truncate, references, trigger on table public.medications from authenticated;
grant select, insert on table public.medications to authenticated;

alter table public.medications enable row level security;

create policy "medications: read with access" on public.medications
  for select to authenticated
  using (public.has_profile_access(profile_id));

create policy "medications: create with access" on public.medications
  for insert to authenticated
  with check (public.has_profile_access(profile_id));


-- ---------------------------------------------------------------------------
-- Argument checks shared by the functions (friendly messages before anything is read)
-- ---------------------------------------------------------------------------

create function public.medication_check_schedule(
  p_name text,
  p_dosage_instructions text,
  p_reminder_times time[],
  p_treatment_start date,
  p_treatment_end date
)
returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if p_name is null or btrim(p_name) = '' then
    raise exception 'validation:Enter the medication name.';
  end if;
  if char_length(btrim(p_name)) > 100 then
    raise exception 'validation:Use at most 100 characters for the medication name.';
  end if;
  if p_dosage_instructions is null or btrim(p_dosage_instructions) = '' then
    raise exception 'validation:Enter the dosage instructions.';
  end if;
  if char_length(btrim(p_dosage_instructions)) > 300 then
    raise exception 'validation:Use at most 300 characters for the dosage instructions.';
  end if;
  if not public.medication_reminder_times_ok(p_reminder_times) then
    raise exception 'validation:Add 1 to 12 different daily reminder times written as HH:mm.';
  end if;
  if p_treatment_start is null or p_treatment_start not between date '1900-01-01' and date '2100-12-31' then
    raise exception 'validation:Enter a start date between 1900 and 2100.';
  end if;
  if p_treatment_end is not null and p_treatment_end < p_treatment_start then
    raise exception 'validation:The end date cannot be before the start date.';
  end if;
  if p_treatment_end is not null and p_treatment_end > date '2100-12-31' then
    raise exception 'validation:Enter an end date up to 2100.';
  end if;
end;
$$;

create function public.medication_check_stock(p_quantity numeric, p_unit text, p_threshold numeric)
returns void
language plpgsql immutable set search_path = ''
as $$
declare
  v_unit text := nullif(btrim(p_unit), '');
begin
  -- all null = not recorded
  if p_quantity is null and v_unit is null and p_threshold is null then
    return;
  end if;
  if p_quantity is null or v_unit is null or p_threshold is null then
    raise exception 'validation:Enter the quantity, the unit and the refill threshold, or leave all three blank.';
  end if;
  if char_length(v_unit) > 30 then
    raise exception 'validation:Use at most 30 characters for the unit.';
  end if;
  if p_quantity < 0 or p_threshold < 0 or p_quantity > 100000 or p_threshold > 100000 then
    raise exception 'validation:The quantity and refill threshold must be from 0 to 100000.';
  end if;
  if p_quantity <> round(p_quantity, 2) or p_threshold <> round(p_threshold, 2) then
    raise exception 'validation:Use at most 2 decimals.';
  end if;
  if lower(v_unit) in ('capsules', 'doses') and (p_quantity <> trunc(p_quantity) or p_threshold <> trunc(p_threshold)) then
    raise exception 'validation:Use whole numbers for %.', v_unit;
  end if;
end;
$$;

revoke all on function public.medication_check_schedule(text, text, time[], date, date) from public, anon, authenticated;
revoke all on function public.medication_check_stock(numeric, text, numeric) from public, anon, authenticated;


-- ---------------------------------------------------------------------------
-- Version-checked changes (the app's only way to change or remove a medication)
-- Order everywhere: version argument -> signed in -> other arguments -> lock profile ->
-- lock medication -> compare version -> write.
-- ---------------------------------------------------------------------------

-- Locks the medication of this profile. The caller has already locked the profile.
-- Missing here = deleted (or never part of this profile): reload needed.
create function public.lock_medication_for_change(p_profile_id uuid, p_medication_id uuid, p_expected_version integer)
returns public.medications
language plpgsql security definer set search_path = ''
as $$
declare
  v_medication public.medications;
begin
  select * into v_medication
  from public.medications
  where id = p_medication_id and profile_id = p_profile_id
  for update;
  if v_medication.id is null or v_medication.version <> p_expected_version then
    raise exception 'stale_record';
  end if;
  return v_medication;
end;
$$;

revoke all on function public.lock_medication_for_change(uuid, uuid, integer) from public, anon, authenticated;

-- FR03: edit the schedule. Stock fields are not touched.
create function public.update_medication(
  p_profile_id uuid,
  p_medication_id uuid,
  p_expected_version integer,
  p_name text,
  p_dosage_instructions text,
  p_reminder_times time[],
  p_treatment_start date,
  p_treatment_end date
)
returns public.medications
language plpgsql security definer set search_path = ''
as $$
declare
  v_medication public.medications;
begin
  perform public.require_version(p_expected_version);
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  perform public.medication_check_schedule(p_name, p_dosage_instructions, p_reminder_times, p_treatment_start, p_treatment_end);

  perform public.lock_profile_for_change(p_profile_id); -- 'not_found' without access
  perform public.lock_medication_for_change(p_profile_id, p_medication_id, p_expected_version);

  update public.medications
  set name = p_name,
      dosage_instructions = p_dosage_instructions,
      reminder_times = p_reminder_times,
      treatment_start = p_treatment_start,
      treatment_end = p_treatment_end
  where id = p_medication_id
  returning * into v_medication;
  return v_medication;
end;
$$;

-- FR06: record, change or clear ("not recorded") the stock by hand. Reminders never call this.
create function public.update_medication_stock(
  p_profile_id uuid,
  p_medication_id uuid,
  p_expected_version integer,
  p_remaining_quantity numeric,
  p_stock_unit text,
  p_refill_threshold numeric
)
returns public.medications
language plpgsql security definer set search_path = ''
as $$
declare
  v_medication public.medications;
begin
  perform public.require_version(p_expected_version);
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  perform public.medication_check_stock(p_remaining_quantity, p_stock_unit, p_refill_threshold);

  perform public.lock_profile_for_change(p_profile_id);
  perform public.lock_medication_for_change(p_profile_id, p_medication_id, p_expected_version);

  update public.medications
  set remaining_quantity = p_remaining_quantity,
      stock_unit = nullif(btrim(p_stock_unit), ''),
      refill_threshold = p_refill_threshold
  where id = p_medication_id
  returning * into v_medication;
  return v_medication;
end;
$$;

-- FR03: remove a medication with its stock. Written prescription details are kept (later
-- migration: links are cleared by the foreign key and linked prescriptions get a new version).
create function public.delete_medication(p_profile_id uuid, p_medication_id uuid, p_expected_version integer)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.require_version(p_expected_version);
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;

  perform public.lock_profile_for_change(p_profile_id);
  perform public.lock_medication_for_change(p_profile_id, p_medication_id, p_expected_version);

  delete from public.medications where id = p_medication_id;
end;
$$;

revoke all on function public.update_medication(uuid, uuid, integer, text, text, time[], date, date) from public, anon;
revoke all on function public.update_medication_stock(uuid, uuid, integer, numeric, text, numeric) from public, anon;
revoke all on function public.delete_medication(uuid, uuid, integer) from public, anon;
grant execute on function public.update_medication(uuid, uuid, integer, text, text, time[], date, date) to authenticated;
grant execute on function public.update_medication_stock(uuid, uuid, integer, numeric, text, numeric) to authenticated;
grant execute on function public.delete_medication(uuid, uuid, integer) to authenticated;



-- ---------------------------------------------------------------------------
-- Safety check (same as Daniel's profile deletion step 2): profile deletion needs every
-- foreign key to family_profiles to be ON DELETE CASCADE. A wrong FK fails this migration.
-- ---------------------------------------------------------------------------
do $$ begin
  if exists (select 1 from pg_constraint c
              where c.contype = 'f' and c.confrelid = 'public.family_profiles'::regclass
                and c.confdeltype <> 'c') then
    raise exception 'a foreign key to family_profiles is not ON DELETE CASCADE';
  end if;
end $$;
