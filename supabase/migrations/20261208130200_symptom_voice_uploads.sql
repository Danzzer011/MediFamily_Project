-- An upload that is still running while its symptom is being deleted must not leave a file behind.
-- Storage checks the access policy when an upload starts, but writes the object row at the end,
-- so the check is repeated by a trigger at that moment (same idea as the medical documents trigger).
-- Run after 20261208130100_symptom_voice.sql.

-- Entries that are being deleted and accept no more audio. Written only by the function below.
create table public.symptom_voice_closed (
  symptom_id uuid primary key references public.symptoms (id) on delete cascade
);
alter table public.symptom_voice_closed enable row level security;
revoke all on public.symptom_voice_closed from public, anon, authenticated;

create function public.close_symptom_voice(p_profile_id uuid, p_symptom_id uuid, p_expected_version integer)
returns void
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
  insert into public.symptom_voice_closed (symptom_id) values (p_symptom_id) on conflict do nothing;
end;
$$;
revoke all on function public.close_symptom_voice(uuid, uuid, integer) from public, anon;
grant execute on function public.close_symptom_voice(uuid, uuid, integer) to authenticated;

create function public.tg_symptom_voice_check_upload()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_symptom_id uuid;
begin
  if new.bucket_id = 'symptom-voice' then
    -- Waits for a deletion or closing that is in progress on this entry.
    select s.id into v_symptom_id from public.symptoms s
      where new.name = s.profile_id::text || '/' || s.id::text || '/voice.m4a'
      for share;
    if v_symptom_id is null
       or exists (select 1 from public.symptom_voice_closed c where c.symptom_id = v_symptom_id) then
      raise exception 'validation:This entry can no longer take a recording.';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.tg_symptom_voice_check_upload() from public, anon, authenticated;

create trigger symptom_voice_check_upload
before insert or update of bucket_id, name on storage.objects
for each row execute function public.tg_symptom_voice_check_upload();

-- If the deletion did not happen and someone edits the entry, it accepts audio again.
create function public.tg_symptom_voice_reopen()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.symptom_voice_closed where symptom_id = new.id;
  return new;
end;
$$;
revoke all on function public.tg_symptom_voice_reopen() from public, anon, authenticated;

create trigger symptoms_40_reopen_voice after update on public.symptoms
  for each row execute function public.tg_symptom_voice_reopen();
