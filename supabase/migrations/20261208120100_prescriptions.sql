-- MediFamily Phase 2: prescriptions (FR04). Owner: Mazen.
--
-- Run once in the SQL Editor of the TEST project, after review and Mohab's deployment approval.
-- Order: Daniel 20261202000000, 20261202000100, 20261208000100 -> Mohab 20261202120500,
-- 20261203000100, 20261206000100 -> 20261208120000_medications_and_stock.sql -> this file.
-- Recovery: docs/mazen/deployment-recovery.md.
--
-- Requires from earlier migrations:
--   * Daniel:  family_profiles, has_profile_access(), require_version(), lock_profile_for_change(),
--              tg_set_insert_defaults(), tg_protect_columns(), tg_bump_version()
--   * Mazen:   medications with unique (id, profile_id)
--   * Mohab:   medical_documents with unique (id, profile_id) and deletion_pending boolean
--              (rows pending deletion are hidden by its read policy)
--
-- Checks agreed with Mohab (message of 8 Dec 2026):
--   1. composite foreign key (attachment_document_id, profile_id) -> medical_documents (id, profile_id)
--   2. ON DELETE SET NULL (attachment_document_id) only - profile_id is never nulled
--   3. the prescription's version increases when its linked document is deleted: the foreign-key
--      action updates the prescription row, which fires tg_bump_version (no trigger on Mohab's table)
--   4. attaching a document that is pending deletion is rejected (checked under a row lock)
--   5. after a document deletion the prescription details, its medicines and the medication
--      schedules are unchanged (only the link is cleared)
-- Plus FR04 / data plan rules: medicines saved together with the prescription, same-profile
-- links only, deleting a prescription keeps schedules and documents, deleting a medication keeps
-- the written medicine and raises the prescription's version, no direct client writes.


-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.prescriptions (
  id uuid primary key default gen_random_uuid(),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  profile_id uuid not null references public.family_profiles (id) on delete cascade,
  doctor_name text not null check (char_length(doctor_name) between 1 and 100 and doctor_name = btrim(doctor_name)),
  speciality text not null check (char_length(speciality) between 1 and 100 and speciality = btrim(speciality)),
  visit_date date not null check (visit_date >= date '1900-01-01'),
  attachment_document_id uuid,
  constraint prescriptions_id_profile_key unique (id, profile_id),
  -- checks 1 + 2: same-profile document only; deleting it clears just the link
  constraint prescriptions_attachment_same_profile
    foreign key (attachment_document_id, profile_id)
    references public.medical_documents (id, profile_id)
    on delete set null (attachment_document_id)
);

-- The medicines as written on the prescription. Protected by the parent's version.
create table public.prescription_medicines (
  id uuid primary key default gen_random_uuid(),
  prescription_id uuid not null,
  profile_id uuid not null,
  medicine_name text not null check (char_length(medicine_name) between 1 and 100 and medicine_name = btrim(medicine_name)),
  dosage_instructions text check (dosage_instructions is null or char_length(dosage_instructions) between 1 and 300),
  medication_id uuid,
  position integer not null check (position between 0 and 29),
  constraint prescription_medicines_parent
    foreign key (prescription_id, profile_id)
    references public.prescriptions (id, profile_id)
    on delete cascade,
  -- same-profile schedule only; deleting the medication keeps the written medicine
  constraint prescription_medicines_medication_same_profile
    foreign key (medication_id, profile_id)
    references public.medications (id, profile_id)
    on delete set null (medication_id),
  constraint prescription_medicines_position_unique unique (prescription_id, position)
);

create index prescriptions_profile_idx on public.prescriptions (profile_id, visit_date desc);
create index prescriptions_attachment_idx on public.prescriptions (attachment_document_id) where attachment_document_id is not null;
create index prescription_medicines_prescription_idx on public.prescription_medicines (prescription_id);
create index prescription_medicines_medication_idx on public.prescription_medicines (medication_id) where medication_id is not null;


-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

-- Shared triggers on prescriptions. tg_bump_version also runs when a foreign-key action clears
-- attachment_document_id (document deleted): that is check 3.
create trigger prescriptions_10_insert_defaults before insert on public.prescriptions
  for each row execute function public.tg_set_insert_defaults();
create trigger prescriptions_20_protect_columns before update on public.prescriptions
  for each row execute function public.tg_protect_columns();
create trigger prescriptions_30_bump_version before update on public.prescriptions
  for each row execute function public.tg_bump_version();

create trigger prescription_medicines_20_protect_columns before update on public.prescription_medicines
  for each row execute function public.tg_protect_columns('prescription_id');

-- A medication was deleted: its links were cleared by the foreign key. Raise the version of each
-- affected prescription, so a form opened before cannot restore the removed link (data plan §7).
create function public.prescription_medicines_link_cleared()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- only rows whose link went from a schedule to none (not when a link is set)
  update public.prescriptions p
  set updated_at = now() -- tg_bump_version raises the version, once per prescription
  where p.id in (
    select distinct n.prescription_id
    from new_rows n
    join old_rows o on o.id = n.id
    where o.medication_id is not null and n.medication_id is null
  );
  return null;
end;
$$;

revoke all on function public.prescription_medicines_link_cleared() from public, anon, authenticated;

create trigger prescription_medicines_link_cleared
  after update on public.prescription_medicines
  referencing old table as old_rows new table as new_rows
  for each statement execute function public.prescription_medicines_link_cleared();


-- ---------------------------------------------------------------------------
-- Permissions: read with access; every change goes through the functions below
-- ---------------------------------------------------------------------------

revoke all on table public.prescriptions, public.prescription_medicines from anon, public;
revoke insert, update, delete, truncate, references, trigger on table public.prescriptions from authenticated;
revoke insert, update, delete, truncate, references, trigger on table public.prescription_medicines from authenticated;
grant select on table public.prescriptions, public.prescription_medicines to authenticated;

alter table public.prescriptions enable row level security;
alter table public.prescription_medicines enable row level security;

create policy "prescriptions: read with access" on public.prescriptions
  for select to authenticated using (public.has_profile_access(profile_id));
create policy "prescription medicines: read with access" on public.prescription_medicines
  for select to authenticated using (public.has_profile_access(profile_id));


-- ---------------------------------------------------------------------------
-- Functions
-- Order: version argument -> signed in -> other arguments -> lock profile -> lock prescription ->
-- compare version -> check links under lock -> write.
-- ---------------------------------------------------------------------------

-- Argument rules (same as src/models/prescriptionValidation.ts), before anything is read.
create function public.prescription_check_input(
  p_doctor_name text,
  p_speciality text,
  p_visit_date date,
  p_medicines jsonb
)
returns void
language plpgsql stable set search_path = ''
as $$
declare
  v_item jsonb;
begin
  if p_doctor_name is null or btrim(p_doctor_name) = '' or char_length(btrim(p_doctor_name)) > 100 then
    raise exception 'validation:Enter the doctor''s name (at most 100 characters).';
  end if;
  if p_speciality is null or btrim(p_speciality) = '' or char_length(btrim(p_speciality)) > 100 then
    raise exception 'validation:Enter the speciality (at most 100 characters).';
  end if;
  if p_visit_date is null or p_visit_date < date '1900-01-01' or p_visit_date > current_date then
    raise exception 'validation:Enter a visit date that is not in the future.';
  end if;
  if p_medicines is null or jsonb_typeof(p_medicines) <> 'array'
    or jsonb_array_length(p_medicines) not between 1 and 30 then
    raise exception 'validation:Add 1 to 30 medicines.';
  end if;
  for v_item in select * from jsonb_array_elements(p_medicines) loop
    if jsonb_typeof(v_item) <> 'object'
      or coalesce(btrim(v_item ->> 'medicine_name'), '') = ''
      or char_length(btrim(v_item ->> 'medicine_name')) > 100
      or char_length(coalesce(btrim(v_item ->> 'dosage_instructions'), '')) > 300 then
      raise exception 'validation:Every medicine needs a name (at most 100 characters) and instructions of at most 300 characters.';
    end if;
  end loop;
end;
$$;

-- Check 4 + same-profile links, under row locks so a document cannot be marked for deletion
-- (or a medication deleted) between this check and the save.
create function public.prescription_check_links(p_profile_id uuid, p_attachment_document_id uuid, p_medicines jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_pending boolean;
  v_medication_id uuid;
begin
  if p_attachment_document_id is not null then
    select deletion_pending into v_pending
    from public.medical_documents
    where id = p_attachment_document_id and profile_id = p_profile_id
    for share;
    if not found then
      raise exception 'validation:The attached document no longer exists. Choose the attachment again.';
    end if;
    if v_pending then
      raise exception 'validation:This document is being deleted and cannot be attached. Choose another file.';
    end if;
  end if;

  for v_medication_id in
    select distinct (item ->> 'medication_id')::uuid
    from jsonb_array_elements(p_medicines) as item
    where item ->> 'medication_id' is not null
  loop
    perform 1 from public.medications where id = v_medication_id and profile_id = p_profile_id for share;
    if not found then
      raise exception 'validation:A linked medication schedule no longer exists. Load the latest version and choose again.';
    end if;
  end loop;
end;
$$;

-- Creates (p_prescription_id null) or updates a prescription together with its medicine list,
-- in one transaction. A new prescription starts at version 1; an edit raises it by exactly 1.
-- Medicine rows keep their id only if it already belonged to this prescription.
create function public.save_prescription(
  p_profile_id uuid,
  p_prescription_id uuid,
  p_expected_version integer,
  p_doctor_name text,
  p_speciality text,
  p_visit_date date,
  p_attachment_document_id uuid,
  p_medicines jsonb
)
returns public.prescriptions
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid := p_prescription_id;
  v_version integer;
  v_existing uuid[] := array[]::uuid[];
  v_prescription public.prescriptions;
begin
  if p_prescription_id is not null then
    perform public.require_version(p_expected_version);
  end if;
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  perform public.prescription_check_input(p_doctor_name, p_speciality, p_visit_date, p_medicines);

  -- lock order: profile, then prescription, then linked document / medications
  perform public.lock_profile_for_change(p_profile_id); -- 'not_found' without access
  if p_prescription_id is not null then
    select version into v_version
    from public.prescriptions
    where id = p_prescription_id and profile_id = p_profile_id
    for update;
    if v_version is null or v_version <> p_expected_version then
      raise exception 'stale_record';
    end if;
    select coalesce(array_agg(id), array[]::uuid[]) into v_existing
    from public.prescription_medicines where prescription_id = p_prescription_id;
  end if;

  perform public.prescription_check_links(p_profile_id, p_attachment_document_id, p_medicines);

  if p_prescription_id is null then
    insert into public.prescriptions (profile_id, doctor_name, speciality, visit_date, attachment_document_id)
    values (p_profile_id, btrim(p_doctor_name), btrim(p_speciality), p_visit_date, p_attachment_document_id)
    returning id into v_id;
  else
    -- the one update of the parent: tg_bump_version raises the version by exactly 1
    update public.prescriptions
    set doctor_name = btrim(p_doctor_name),
        speciality = btrim(p_speciality),
        visit_date = p_visit_date,
        attachment_document_id = p_attachment_document_id
    where id = p_prescription_id;
    delete from public.prescription_medicines where prescription_id = p_prescription_id;
  end if;

  insert into public.prescription_medicines (id, prescription_id, profile_id, medicine_name, dosage_instructions, medication_id, position)
  select
    case when (t.item ->> 'id') is not null and (t.item ->> 'id')::uuid = any (v_existing)
      then (t.item ->> 'id')::uuid else gen_random_uuid() end,
    v_id,
    p_profile_id,
    btrim(t.item ->> 'medicine_name'),
    nullif(btrim(t.item ->> 'dosage_instructions'), ''),
    (t.item ->> 'medication_id')::uuid,
    (t.ordinality - 1)::integer
  from jsonb_array_elements(p_medicines) with ordinality as t (item, ordinality);

  select * into v_prescription from public.prescriptions where id = v_id;
  return v_prescription;
end;
$$;

-- Deletes the prescription and its medicine rows. Linked medications and documents are kept.
create function public.delete_prescription(p_profile_id uuid, p_prescription_id uuid, p_expected_version integer)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_version integer;
begin
  perform public.require_version(p_expected_version);
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  perform public.lock_profile_for_change(p_profile_id);
  select version into v_version
  from public.prescriptions
  where id = p_prescription_id and profile_id = p_profile_id
  for update;
  if v_version is null or v_version <> p_expected_version then
    raise exception 'stale_record';
  end if;
  delete from public.prescriptions where id = p_prescription_id;
end;
$$;

-- Links one written medicine to a schedule of the same profile (after "Create medication schedule").
create function public.link_prescription_medicine(
  p_profile_id uuid,
  p_prescription_id uuid,
  p_expected_version integer,
  p_medicine_id uuid,
  p_medication_id uuid
)
returns public.prescriptions
language plpgsql security definer set search_path = ''
as $$
declare
  v_prescription public.prescriptions;
begin
  perform public.require_version(p_expected_version);
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  if p_medicine_id is null or p_medication_id is null then
    raise exception 'validation:Choose the medicine and the schedule to link.';
  end if;
  perform public.lock_profile_for_change(p_profile_id);
  select * into v_prescription
  from public.prescriptions
  where id = p_prescription_id and profile_id = p_profile_id
  for update;
  if v_prescription.id is null or v_prescription.version <> p_expected_version then
    raise exception 'stale_record';
  end if;
  perform 1 from public.prescription_medicines where id = p_medicine_id and prescription_id = p_prescription_id;
  if not found then
    raise exception 'stale_record';
  end if;
  perform public.prescription_check_links(p_profile_id, null, jsonb_build_array(jsonb_build_object('medication_id', p_medication_id)));

  update public.prescription_medicines set medication_id = p_medication_id where id = p_medicine_id;
  update public.prescriptions set updated_at = now() where id = p_prescription_id
  returning * into v_prescription;
  return v_prescription;
end;
$$;

revoke all on function public.prescription_check_input(text, text, date, jsonb) from public, anon, authenticated;
revoke all on function public.prescription_check_links(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.save_prescription(uuid, uuid, integer, text, text, date, uuid, jsonb) from public, anon;
revoke all on function public.delete_prescription(uuid, uuid, integer) from public, anon;
revoke all on function public.link_prescription_medicine(uuid, uuid, integer, uuid, uuid) from public, anon;
grant execute on function public.save_prescription(uuid, uuid, integer, text, text, date, uuid, jsonb) to authenticated;
grant execute on function public.delete_prescription(uuid, uuid, integer) to authenticated;
grant execute on function public.link_prescription_medicine(uuid, uuid, integer, uuid, uuid) to authenticated;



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
