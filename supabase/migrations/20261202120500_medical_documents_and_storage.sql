-- =============================================================================
-- MediFamily: medical documents table, private storage bucket and document RPC
-- Contract: MediFamily_Phase2_Database_Contract.md §1.5, §5.3, §5.4, §6
-- Follows supabase/HANDOFF.md §5–§7 (Daniel's foundation). Owner: Mohab.
-- Status: CORRECTED DRAFT (Task 11A). Not yet applied to any database.
--
-- Runs after (and requires):
--   20261202000000_profiles_and_sharing.sql
--     public.family_profiles, public.has_profile_access(uuid), public.require_version(integer),
--     public.lock_profile_for_change(uuid)
--   20261202000100_shared_helpers_and_membership_rpcs.sql
--     public.tg_set_insert_defaults(), public.tg_protect_columns(), public.tg_bump_version()
-- No shared function is redefined here. The preflight block stops the migration with a clear
-- message if any of them is missing.
--
-- Errors (same order as HANDOFF §6), raised as plain messages that toSupabaseAppError maps:
--   not signed in / prohibited       -> 'not_allowed'
--   bad arguments (incl. version)    -> 'validation:<text>'   (checked before any record is read)
--   missing, inaccessible or pending -> 'not_found'
--   valid but outdated version       -> 'stale_record'
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Preflight: shared objects from Daniel's two migrations must already exist
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.family_profiles') is null then
    raise exception 'medical_documents migration: public.family_profiles is missing (apply 20261202000000 first)';
  end if;
  if to_regprocedure('public.has_profile_access(uuid)') is null
     or to_regprocedure('public.require_version(integer)') is null
     or to_regprocedure('public.lock_profile_for_change(uuid)') is null then
    raise exception 'medical_documents migration: access/version helpers are missing (apply 20261202000000 first)';
  end if;
  if to_regprocedure('public.tg_set_insert_defaults()') is null
     or to_regprocedure('public.tg_protect_columns()') is null
     or to_regprocedure('public.tg_bump_version()') is null then
    raise exception 'medical_documents migration: shared trigger functions are missing (apply 20261202000100 first)';
  end if;
  if to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then
    raise exception 'medical_documents migration: Supabase Storage schema is missing';
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. Table. Matches src/models/MedicalDocument.ts:
--    id, version, createdAt, updatedAt, profileId, title, category, relevantDate,
--    storagePath, originalFileName, mimeType. deletion_pending is server-only.
-- -----------------------------------------------------------------------------
create table public.medical_documents (
  id                  uuid        primary key default gen_random_uuid(),
  version             integer     not null default 1,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  profile_id          uuid        not null
                                  references public.family_profiles (id) on delete cascade,
  title               text        not null,
  category            text        not null,
  relevant_date       date        not null,
  storage_path        text        not null,
  original_file_name  text        not null,
  mime_type           text        not null,
  deletion_pending    boolean     not null default false,

  constraint medical_documents_version_check
    check (version >= 1),
  constraint medical_documents_title_check
    check (char_length(btrim(title)) between 1 and 100),
  constraint medical_documents_category_check
    check (category in ('prescription', 'lab_report', 'scan', 'other')),
  -- the five canonical types (confirmed 3 Dec); the app normalises image/jpg to image/jpeg
  constraint medical_documents_mime_type_check
    check (mime_type in ('image/jpeg', 'image/png', 'image/heic', 'image/webp', 'application/pdf')),
  constraint medical_documents_original_file_name_check
    check (char_length(original_file_name) between 1 and 255),
  -- {profile_id}/{upload_id}/{file_name}: the same rule as the storage INSERT policy (§6):
  -- folder 1 = this row's profile id, folder 2 = 8-64 of A-Z a-z 0-9 _ -,
  -- file name = 1-255 characters without '/', and not '.' or '..'
  constraint medical_documents_storage_path_check
    check (
      char_length(storage_path) <= 1024
      and storage_path ~ ('^' || profile_id::text || '/[A-Za-z0-9_-]{8,64}/[^/]{1,255}$')
      and split_part(storage_path, '/', 3) not in ('.', '..')
    ),
  constraint medical_documents_storage_path_key
    unique (storage_path),
  -- target of the same-profile composite FK from public.prescriptions (contract §1.6)
  constraint medical_documents_id_profile_key
    unique (id, profile_id)
);

comment on table public.medical_documents is
  'FR07 medical documents. File bytes live in the private medical-documents bucket; prescription attachments (FR04) are rows here.';
comment on column public.medical_documents.storage_path is
  'Object key in the medical-documents bucket: {profile_id}/{upload_id}/{file_name}. Kept unchanged after insert (tg_protect_columns).';
comment on column public.medical_documents.mime_type is
  'Declared content type, checked against the uploaded object''s metadata. Not proof of the actual file contents.';
comment on column public.medical_documents.deletion_pending is
  'Server-only. True while a server-side deletion removes the file; hides the row and the file from clients. Cannot be cleared again (tg_protect_columns).';

create index medical_documents_profile_date_idx
  on public.medical_documents (profile_id, relevant_date desc, created_at desc);

-- lets the later server-side deletion workflows find rows to retry
create index medical_documents_deletion_pending_idx
  on public.medical_documents (profile_id)
  where deletion_pending;

-- -----------------------------------------------------------------------------
-- 2. Triggers. Postgres runs same-kind triggers in name order; the 10/15/20/30
--    prefixes fix that order (HANDOFF §5). No trigger arguments are needed: the
--    file columns storage_path, original_file_name and mime_type are in
--    tg_protect_columns' default list.
-- -----------------------------------------------------------------------------

-- 10 (before insert, shared): version = 1, created_at = updated_at = now(), deletion_pending = false
create trigger medical_documents_10_insert_defaults
  before insert on public.medical_documents
  for each row execute function public.tg_set_insert_defaults();

-- 15 (before insert, this module): authorise the write under the profile lock, then check the upload.
-- Locking the profile row first (lock_profile_for_change, FOR UPDATE) is the same lock order as
-- request_profile_deletion, revoke_member and leave_profile, so a concurrent deletion or revocation
-- either commits first (then this insert is refused with 'not_found') or waits until this insert
-- has committed. The RLS INSERT policy alone cannot give that guarantee because it does not lock.
create function public.tg_medical_documents_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_object_mime  text;
  v_object_size  bigint;
  v_object_owner text;
begin
  -- 'not_allowed' without a session; 'not_found' if the profile is missing, pending deletion
  -- or no longer accessible to the caller, re-checked now that the profile row is locked
  perform public.lock_profile_for_change(new.profile_id);

  -- The file must already be uploaded to this exact path by this caller. Reading storage
  -- metadata needs definer rights (clients cannot read storage.objects directly).
  select lower(o.metadata ->> 'mimetype'),
         (o.metadata ->> 'size')::bigint,
         o.owner_id
    into v_object_mime, v_object_size, v_object_owner
    from storage.objects o
   where o.bucket_id = 'medical-documents'
     and o.name = new.storage_path;

  if not found then
    raise exception 'validation:The file was not uploaded. Try again.';
  end if;
  if v_object_owner is distinct from (select auth.uid())::text then
    -- someone else's upload (even in a shared profile) cannot be claimed
    raise exception 'not_allowed';
  end if;
  -- strict: the bucket accepts only canonical types and the app uploads image/jpg as image/jpeg.
  -- This compares declared metadata only; it is not proof of the file's actual contents.
  if v_object_mime is null or v_object_mime is distinct from new.mime_type then
    raise exception 'validation:The uploaded file type does not match the document.';
  end if;
  if v_object_size is null or v_object_size < 1 or v_object_size > 10485760 then
    raise exception 'validation:The file must be between 1 byte and 10 MiB.';
  end if;

  return new;
end;
$$;

revoke all on function public.tg_medical_documents_before_insert() from public, anon, authenticated;

create trigger medical_documents_15_before_insert
  before insert on public.medical_documents
  for each row execute function public.tg_medical_documents_before_insert();

-- 20 (before update, shared): silently KEEPS the old id, profile_id, created_at,
-- storage_path, original_file_name and mime_type (it does not raise), and keeps
-- deletion_pending true once it is true
create trigger medical_documents_20_protect_columns
  before update on public.medical_documents
  for each row execute function public.tg_protect_columns();

-- 30 (before update, shared): version = old.version + 1, updated_at = now(); the only version trigger
create trigger medical_documents_30_bump_version
  before update on public.medical_documents
  for each row execute function public.tg_bump_version();

-- -----------------------------------------------------------------------------
-- 3. Privileges and row-level security (HANDOFF §7)
--    RLS enabled, not forced (documented team deviation, confirmed 3 Dec).
--    Clients may SELECT and INSERT. They never UPDATE or DELETE directly: details change
--    only through update_document_details(); deletion is a later server-side workflow.
-- -----------------------------------------------------------------------------
alter table public.medical_documents enable row level security;

revoke all on table public.medical_documents from public, anon, authenticated;

grant select on table public.medical_documents to authenticated;
-- column-level INSERT: id, version, timestamps and deletion_pending cannot be sent at all
grant insert (profile_id, title, category, relevant_date, storage_path, original_file_name, mime_type)
  on table public.medical_documents to authenticated;

create policy "medical_documents: read with access"
  on public.medical_documents
  for select
  to authenticated
  using (
    not deletion_pending
    and public.has_profile_access(profile_id)
  );

create policy "medical_documents: add with access"
  on public.medical_documents
  for insert
  to authenticated
  with check (
    not deletion_pending
    and public.has_profile_access(profile_id)
  );

-- No UPDATE or DELETE policies and no UPDATE/DELETE grants: direct changes are refused.

-- -----------------------------------------------------------------------------
-- 4. update_document_details: title, category and relevant date only.
--    Pattern from update_profile_basic: require_version -> lock profile -> lock row ->
--    re-check -> compare version -> update.
-- -----------------------------------------------------------------------------
create function public.update_document_details(
  p_document_id      uuid,
  p_expected_version integer,
  p_title            text,
  p_category         text,
  p_relevant_date    date
)
returns public.medical_documents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile_id uuid;
  v_document   public.medical_documents;
  v_title      text := btrim(p_title);
begin
  -- 1. bad arguments -> validation, before any record is read (reveals nothing)
  perform public.require_version(p_expected_version);
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  if p_document_id is null then
    raise exception 'validation:Choose a document.';
  end if;
  if v_title is null or char_length(v_title) = 0 then
    raise exception 'validation:Enter a title.';
  end if;
  if char_length(v_title) > 100 then
    raise exception 'validation:Use at most 100 characters.';
  end if;
  if p_category is null or p_category not in ('prescription', 'lab_report', 'scan', 'other') then
    raise exception 'validation:Choose a category.';
  end if;
  if p_relevant_date is null then
    raise exception 'validation:Enter the date.';
  end if;

  -- 2. find the document's profile (no lock yet); unknown id -> not_found
  select d.profile_id into v_profile_id
    from public.medical_documents d
   where d.id = p_document_id;
  if v_profile_id is null then
    raise exception 'not_found';
  end if;

  -- 3. profile first (same lock order as deletion and revocation): not_found without access
  perform public.lock_profile_for_change(v_profile_id);

  -- 4. then the row, and re-check everything now that both are locked
  select d.* into v_document
    from public.medical_documents d
   where d.id = p_document_id
     for update;
  if not found or v_document.deletion_pending or v_document.profile_id <> v_profile_id then
    raise exception 'not_found';
  end if;

  -- 5. valid but outdated version
  if v_document.version <> p_expected_version then
    raise exception 'stale_record';
  end if;

  -- 6. only the editable details; tg_bump_version sets version/updated_at and
  --    tg_protect_columns keeps the file metadata
  update public.medical_documents d
     set title         = v_title,
         category      = p_category,
         relevant_date = p_relevant_date
   where d.id = p_document_id
  returning d.* into v_document;

  return v_document;
end;
$$;

revoke all on function public.update_document_details(uuid, integer, text, text, date) from public, anon;
grant execute on function public.update_document_details(uuid, integer, text, text, date) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. Private storage bucket (the documents module creates it; HANDOFF §7)
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'medical-documents',
  'medical-documents',
  false,
  10485760,  -- 10 MiB
  array['image/jpeg', 'image/png', 'image/heic', 'image/webp', 'application/pdf']
)
on conflict (id) do update
  set public             = false,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- -----------------------------------------------------------------------------
-- 6. Storage policies on storage.objects, bucket medical-documents only.
--    Path {profile_id}/{upload_id}/{file_name}, the same rules as the table check (§1).
--    Every policy is restricted to this bucket. Storage policies are permissive (OR-ed), so
--    a broad policy elsewhere on storage.objects would widen access: run the review query in
--    the Task 11A notes before applying.
-- -----------------------------------------------------------------------------

-- Upload: only into a profile the caller can access (false for pending invitees, outsiders and
-- profiles pending deletion). No overwrite: there is no UPDATE policy (upsert is refused) and an
-- existing name fails the unique key.
create policy "medical-documents: upload with access"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'medical-documents'
    and coalesce(array_length(storage.foldername(name), 1), 0) = 2
    and (storage.foldername(name))[2] ~ '^[A-Za-z0-9_-]{8,64}$'
    and char_length(storage.filename(name)) between 1 and 255
    and storage.filename(name) not in ('.', '..')
    and case
          when (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          then public.has_profile_access(((storage.foldername(name))[1])::uuid)
          else false
        end
  );

-- Download / signed URL: only files of an existing, non-pending document row of an accessible
-- profile. Orphan uploads (no row) and files being deleted are unreadable.
create policy "medical-documents: read via document"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'medical-documents'
    and exists (
      select 1
        from public.medical_documents d
       where d.storage_path = objects.name
         and not d.deletion_pending
         and public.has_profile_access(d.profile_id)
    )
  );

-- No UPDATE and no DELETE policy for this bucket: files are immutable for clients and are removed
-- only by later server-side code using the service role (document deletion, profile deletion step 2,
-- orphan clean-up). Not built in this migration.
