-- STAND-INS for the other modules' tables, used only by profile-deletion-pglite.mjs (never applied to
-- Supabase). The real appointments, health_measurements, medications and prescriptions migrations do
-- not exist in any branch yet (8 Dec), so these follow the shared contract (HANDOFF §7) and the
-- prescription attachment rule from Mohab's Task 13 contract, to check how profile deletion cascades.
-- The live check must be repeated once the real migrations exist (query in HANDOFF §7).

create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  profile_id uuid not null references public.family_profiles (id) on delete cascade,
  title text not null
);
create table public.health_measurements (
  id uuid primary key default gen_random_uuid(),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  profile_id uuid not null references public.family_profiles (id) on delete cascade,
  kind text not null
);
create table public.medications (
  id uuid primary key default gen_random_uuid(),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  profile_id uuid not null references public.family_profiles (id) on delete cascade,
  name text not null,
  unique (id, profile_id)
);
create table public.prescriptions (
  id uuid primary key default gen_random_uuid(),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  profile_id uuid not null references public.family_profiles (id) on delete cascade,
  medication_id uuid,
  attachment_document_id uuid,
  constraint prescriptions_medication_fk foreign key (medication_id, profile_id)
    references public.medications (id, profile_id) on delete set null (medication_id),
  constraint prescriptions_attachment_fk foreign key (attachment_document_id, profile_id)
    references public.medical_documents (id, profile_id) on delete set null (attachment_document_id)
);

do $$
declare
  v_table text;
begin
  foreach v_table in array array['appointments', 'health_measurements', 'medications', 'prescriptions'] loop
    execute format('create trigger %1$s_10_insert_defaults before insert on public.%1$I for each row execute function public.tg_set_insert_defaults()', v_table);
    execute format('create trigger %1$s_20_protect_columns before update on public.%1$I for each row execute function public.tg_protect_columns()', v_table);
    execute format('create trigger %1$s_30_bump_version before update on public.%1$I for each row execute function public.tg_bump_version()', v_table);
  end loop;
end;
$$;
