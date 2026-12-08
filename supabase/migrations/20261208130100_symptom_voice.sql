-- Private audio only. One fixed object per saved symptom, maximum 5 MiB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('symptom-voice', 'symptom-voice', false, 5242880, array['audio/mp4']);

-- Avoid casting untrusted object names to uuid. The parent symptom must still exist.
create function public.can_access_symptom_voice(object_name text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.symptoms s
    where object_name = s.profile_id::text || '/' || s.id::text || '/voice.m4a'
      and public.has_profile_access(s.profile_id)
  );
$$;
revoke all on function public.can_access_symptom_voice(text) from public, anon;
grant execute on function public.can_access_symptom_voice(text) to authenticated;

create policy symptom_voice_select on storage.objects for select to authenticated
using (bucket_id = 'symptom-voice' and public.can_access_symptom_voice(name));
create policy symptom_voice_insert on storage.objects for insert to authenticated
with check (bucket_id = 'symptom-voice' and public.can_access_symptom_voice(name));
create policy symptom_voice_update on storage.objects for update to authenticated
using (bucket_id = 'symptom-voice' and public.can_access_symptom_voice(name))
with check (bucket_id = 'symptom-voice' and public.can_access_symptom_voice(name));
create policy symptom_voice_delete on storage.objects for delete to authenticated
using (bucket_id = 'symptom-voice' and public.can_access_symptom_voice(name));
-- Deleting a symptom revokes access immediately. Orphan bytes must be cleaned via
-- the Storage API by an administrator; never delete storage.objects rows with SQL.
