-- =============================================================================
-- MediFamily: medical documents, secure download (follow-up to 20261202120500)
-- Owner: Mohab. Status: DRAFT for review (Task 11A security). Not applied.
--
-- Why: authenticated Storage downloads are cached by the Supabase CDN per access token and are
-- served from that cache without re-checking RLS until the token expires (confirmed on
-- medifamily-test in tests 39/40 and the cache probes; Supabase KB "Private bucket files are still
-- accessible after you remove access or logout"). Files are therefore served only by the Edge
-- Function download-document, which checks current access through RLS on every request and
-- returns the bytes with Cache-Control: private, no-store.
--
-- What this migration changes: it removes the ONLY client read path on the medical-documents
-- bucket, the storage.objects SELECT policy "medical-documents: read via document". Without it,
-- clients can no longer
--   - download directly (/storage/v1/object/authenticated/medical-documents/...),
--   - create signed URLs for the bucket (createSignedUrl needs SELECT on the object),
--   - list or read object metadata of the bucket.
-- Fresh direct requests are refused at the origin, so they are never cached again.
--
-- Unchanged: the upload policy "medical-documents: upload with access" (INSERT), the private
-- bucket with its 10 MiB limit and five MIME types, the medical_documents table, its RLS policies
-- (metadata stays readable for authorised users), the insert trigger (reads storage.objects with
-- definer rights, unaffected), update_document_details and its version checks, and the absence
-- of any client UPDATE/DELETE on files or rows.
--
-- Uploads do not depend on the removed policy: in the applied migration that SELECT policy was
-- already FALSE for every new upload (it requires an existing document row, and the row is only
-- created after the upload), and uploads succeeded (integration tests 1-5, 10).
--
-- Remaining window (not fixable in SQL): responses that the CDN or a browser cached BEFORE this
-- migration can still be served to the same access token until that token expires (default 1 h)
-- or the cache entry is evicted. A CDN purge (Pro plan and above, secret key) can clear them
-- right after applying; see the Task 11A security report.
-- =============================================================================

-- 0. Preflight: the medical documents migration is applied and its policies are as expected
do $$
begin
  if to_regclass('public.medical_documents') is null then
    raise exception 'secure download migration: apply 20261202120500_medical_documents_and_storage.sql first';
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                  and policyname = 'medical-documents: read via document' and cmd = 'SELECT') then
    raise exception 'secure download migration: policy "medical-documents: read via document" not found (already applied?)';
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                  and policyname = 'medical-documents: upload with access' and cmd = 'INSERT') then
    raise exception 'secure download migration: upload policy missing; stop and investigate';
  end if;
end;
$$;

-- 1. Remove direct client reads (downloads, signed URLs, listing) for the bucket
drop policy "medical-documents: read via document" on storage.objects;

-- 2. Post-check: no remaining SELECT/ALL/UPDATE/DELETE policy on storage.objects may reach this bucket.
--    Storage policies are permissive (OR-ed), so any policy that is not explicitly limited to another
--    bucket would give clients access again. Fails (and rolls back) if one exists.
do $$
declare
  v_bad text;
begin
  select string_agg(policyname || ' (' || cmd || ')', ', ')
    into v_bad
    from pg_policies
   where schemaname = 'storage'
     and tablename = 'objects'
     and cmd in ('SELECT', 'ALL', 'UPDATE', 'DELETE')
     and (
           coalesce(qual, '') like '%medical-documents%'
        or coalesce(with_check, '') like '%medical-documents%'
        or coalesce(qual, '') not like '%bucket_id%'
         );
  if v_bad is not null then
    raise exception 'secure download migration: policies still allow client access to medical-documents: %', v_bad;
  end if;
end;
$$;

comment on table public.medical_documents is
  'FR07 medical documents. File bytes live in the private medical-documents bucket and are served only by the download-document Edge Function (no direct client reads); prescription attachments (FR04) are rows here.';
