-- Read-only snapshot of MediFamily-test, run in the SQL Editor once BEFORE and once AFTER applying
-- 20261208120000_medications_and_stock.sql and 20261208120100_prescriptions.sql. Changes nothing.
-- Both runs must give the same rows (Mazen's new objects are left out), which shows that existing
-- data and every other module's schema (including the symptoms migration 20261208130000) are unchanged.
with mazen_tables(name) as (values ('medications'), ('prescriptions'), ('prescription_medicines')),
mazen_functions(name) as (values
  ('medication_reminder_times_ok'), ('medications_normalise'), ('medication_check_schedule'),
  ('medication_check_stock'), ('lock_medication_for_change'), ('update_medication'),
  ('update_medication_stock'), ('delete_medication'), ('prescription_medicines_link_cleared'),
  ('prescription_check_input'), ('prescription_check_links'), ('save_prescription'),
  ('delete_prescription'), ('link_prescription_medicine')),
other_tables as (
  select c.oid, c.relname
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and c.relname not in (select name from mazen_tables)
)
-- 1. exact row count of every other public table
select 'rows' as kind, relname as object,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', relname), false, true, '')))[1]::text as value
from other_tables
union all
-- 2. fingerprint of their columns, constraints, policies and triggers
select 'schema', relname, md5(concat_ws('|',
  (select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull, ',' order by a.attnum)
     from pg_attribute a where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped),
  (select string_agg(pg_get_constraintdef(k.oid), ',' order by k.conname) from pg_constraint k where k.conrelid = t.oid),
  (select string_agg(p.polname || coalesce(pg_get_expr(p.polqual, p.polrelid, true), '') || coalesce(pg_get_expr(p.polwithcheck, p.polrelid, true), ''), ',' order by p.polname) from pg_policy p where p.polrelid = t.oid),
  (select string_agg(pg_get_triggerdef(g.oid), ',' order by g.tgname) from pg_trigger g where g.tgrelid = t.oid and not g.tgisinternal)))
from other_tables t
union all
-- 3. fingerprint of every other public function
select 'functions', 'public (not Mazen)', md5(string_agg(pg_get_functiondef(p.oid), '|' order by p.oid::regprocedure::text))
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prokind = 'f' and p.proname not in (select name from mazen_functions)
union all
-- 4. Storage objects (documents' files)
select 'rows', 'storage.objects', count(*)::text from storage.objects
order by 1, 2;
