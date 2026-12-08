-- Access-rule checks for the symptoms table and voice storage rules. Each line prints PASS or FAIL.
-- Local only: on an empty throwaway Postgres run symptoms-local-stubs.sql, then every file in
-- ../migrations in order, then this file with: psql -q -At -f symptoms-access-test.sql
\set QUIET on
create schema t; grant usage on schema t to anon, authenticated;
create function t.rows(label text, q text, n bigint) returns text language plpgsql as $$
declare c bigint; begin
  execute 'with x as (' || q || ') select count(*) from x' into c;
  return case when c = n then 'PASS ' else 'FAIL (' || c || ' rows) ' end || label;
exception when others then return 'FAIL (' || sqlerrm || ') ' || label; end $$;
create function t.denied(label text, stmt text, pattern text) returns text language plpgsql as $$
begin
  execute stmt; return 'FAIL (was allowed) ' || label;
exception when others then
  return case when sqlerrm ilike '%' || pattern || '%' then 'PASS ' else 'FAIL (' || sqlerrm || ') ' end || label;
end $$;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'a@test.local'),
  ('00000000-0000-0000-0000-00000000000b', 'b@test.local'),
  ('00000000-0000-0000-0000-00000000000c', 'c@test.local');

set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
insert into public.family_profiles (id, name, date_of_birth) values ('10000000-0000-0000-0000-000000000001', 'Test Person', '1970-01-01');
select t.rows('owner adds an entry', $q$ insert into public.symptoms (id, profile_id, name, severity, started_at, duration_minutes, body_area)
  values ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Headache', 5, now(), 30, 'head') returning id $q$, 1);
select t.denied('severity 11 refused', $q$ insert into public.symptoms (profile_id, name, severity, started_at, duration_minutes) values ('10000000-0000-0000-0000-000000000001','x',11,now(),1) $q$, 'check');
select t.denied('unknown body area refused', $q$ insert into public.symptoms (profile_id, name, severity, started_at, duration_minutes, body_area) values ('10000000-0000-0000-0000-000000000001','x',1,now(),1,'tail') $q$, 'check');
select t.denied('blank name refused', $q$ insert into public.symptoms (profile_id, name, severity, started_at, duration_minutes) values ('10000000-0000-0000-0000-000000000001','   ',1,now(),1) $q$, 'check');
select t.denied('direct update refused', $q$ update public.symptoms set severity = 1 $q$, 'permission denied');
select t.denied('direct delete refused', $q$ delete from public.symptoms $q$, 'permission denied');
select t.rows('owner can attach a voice file', $q$ insert into storage.objects (bucket_id, name) values ('symptom-voice','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/voice.m4a') returning id $q$, 1);
select t.denied('other file name refused', $q$ insert into storage.objects (bucket_id, name) values ('symptom-voice','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/other.m4a') $q$, 'can no longer take');

set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select t.rows('stranger sees no entries', 'select * from public.symptoms', 0);
select t.rows('stranger sees no voice files', 'select * from storage.objects', 0);
select t.denied('stranger cannot add', $q$ insert into public.symptoms (profile_id, name, severity, started_at, duration_minutes) values ('10000000-0000-0000-0000-000000000001','x',1,now(),1) $q$, 'row-level');
select t.denied('stranger cannot update', $q$ select public.update_symptom('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',1,'x',1,now(),1,null,null) $q$, 'not_found');
select t.denied('stranger cannot delete', $q$ select public.delete_symptom('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',1) $q$, 'not_found');

reset role;
insert into public.profile_members (profile_id, user_id) values ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000c');
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select t.rows('family member sees the entry', 'select * from public.symptoms', 1);
select t.rows('family member can update', $q$ select * from public.update_symptom('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',1,' Migraine ',7,now(),45,'  ','neck') $q$, 1);
select t.rows('update saved, trimmed, version bumped', $q$ select * from public.symptoms where name='Migraine' and severity=7 and body_area='neck' and notes is null and version=2 $q$, 1);
select t.denied('old version refused', $q$ select public.update_symptom('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',1,'x',1,now(),1,null,null) $q$, 'stale_record');
select t.denied('old version cannot delete', $q$ select public.delete_symptom('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',1) $q$, 'stale_record');

reset role; set role anon; set request.jwt.claim.sub = '';
select t.denied('signed-out user cannot read', 'select * from public.symptoms', 'permission denied');
select t.rows('signed-out user sees no voice files', 'select * from storage.objects', 0);

reset role; set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select t.denied('stranger cannot close uploads', $q$ select public.close_symptom_voice('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',2) $q$, 'not_found');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select t.denied('old version cannot close uploads', $q$ select public.close_symptom_voice('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',1) $q$, 'stale_record');
select t.denied('closed list is private', 'select * from public.symptom_voice_closed', 'permission denied');
select t.rows('owner closes uploads', $q$ select public.close_symptom_voice('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',2) $q$, 1);
select t.denied('replacing a note is refused while closing', $q$ insert into storage.objects (bucket_id, name) values ('symptom-voice','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/voice.m4a') on conflict (bucket_id, name) do update set updated_at = now() $q$, 'can no longer take');
select t.denied('late upload refused while closing', $q$ insert into storage.objects (bucket_id, name) values ('symptom-voice','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/voice.m4a') $q$, 'can no longer take');
reset role;
select t.denied('late upload refused even for the storage service', $q$ insert into storage.objects (bucket_id, name) values ('symptom-voice','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/voice.m4a') $q$, 'can no longer take');
set role authenticated;
select t.rows('an edit reopens uploads', $q$ select * from public.update_symptom('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',2,'Migraine',7,now(),45,null,'neck') $q$, 1);
select t.rows('upload accepted again (replace, as the app does)', $q$ insert into storage.objects (bucket_id, name) values ('symptom-voice','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/voice.m4a') on conflict (bucket_id, name) do update set updated_at = now() returning id $q$, 1);

reset role; set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select t.rows('owner can delete', $q$ select public.delete_symptom('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',3) $q$, 1);
select t.rows('entry is gone', 'select * from public.symptoms', 0);
select t.rows('voice file unreachable after delete', 'select * from storage.objects', 0);
reset role;
select t.rows('database alone keeps the file, so the app removes it first', 'select * from storage.objects', 1);
delete from storage.objects;
select t.denied('upload for a deleted entry refused', $q$ insert into storage.objects (bucket_id, name) values ('symptom-voice','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/voice.m4a') $q$, 'can no longer take');
