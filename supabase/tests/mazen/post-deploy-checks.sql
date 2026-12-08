-- Read-only checks after applying 20261208120000_medications_and_stock.sql and
-- 20261208120100_prescriptions.sql on MediFamily-test. Changes nothing. Run in the SQL Editor;
-- every row must show pass = true.

with checks(check_name, pass, detail) as (
  -- tables exist
  select 'tables exist',
         to_regclass('public.medications') is not null and to_regclass('public.prescriptions') is not null
           and to_regclass('public.prescription_medicines') is not null, ''
  -- every FK to family_profiles cascades (Daniel's profile deletion rule)
  union all
  select 'FKs to family_profiles are CASCADE',
         not exists (select 1 from pg_constraint c where c.contype = 'f'
                       and c.confrelid = 'public.family_profiles'::regclass and c.confdeltype <> 'c'),
         (select count(*)::text || ' FKs' from pg_constraint c where c.contype = 'f' and c.confrelid = 'public.family_profiles'::regclass)
  -- the two link FKs: composite, validated, ON DELETE SET NULL (link column only)
  union all
  select 'attachment FK (attachment_document_id, profile_id) SET NULL (attachment_document_id)',
         exists (select 1 from pg_constraint c where c.conname = 'prescriptions_attachment_same_profile' and c.convalidated
                   and pg_get_constraintdef(c.oid) like 'FOREIGN KEY (attachment_document_id, profile_id) REFERENCES medical_documents(id, profile_id) ON DELETE SET NULL (attachment_document_id)%'),
         (select pg_get_constraintdef(oid) from pg_constraint where conname = 'prescriptions_attachment_same_profile')
  union all
  select 'medication FK (medication_id, profile_id) SET NULL (medication_id)',
         exists (select 1 from pg_constraint c where c.conname = 'prescription_medicines_medication_same_profile' and c.convalidated
                   and pg_get_constraintdef(c.oid) like 'FOREIGN KEY (medication_id, profile_id) REFERENCES medications(id, profile_id) ON DELETE SET NULL (medication_id)%'),
         (select pg_get_constraintdef(oid) from pg_constraint where conname = 'prescription_medicines_medication_same_profile')
  -- RLS on, client cannot UPDATE/DELETE (and cannot INSERT prescriptions directly)
  union all
  select 'RLS enabled on the three tables',
         (select bool_and(relrowsecurity) from pg_class where oid in ('public.medications'::regclass,
           'public.prescriptions'::regclass, 'public.prescription_medicines'::regclass)), ''
  union all
  select 'authenticated has no UPDATE/DELETE on the three tables',
         not has_table_privilege('authenticated', 'public.medications', 'UPDATE')
         and not has_table_privilege('authenticated', 'public.medications', 'DELETE')
         and not has_table_privilege('authenticated', 'public.prescriptions', 'UPDATE')
         and not has_table_privilege('authenticated', 'public.prescriptions', 'DELETE')
         and not has_table_privilege('authenticated', 'public.prescription_medicines', 'UPDATE')
         and not has_table_privilege('authenticated', 'public.prescription_medicines', 'DELETE'), ''
  union all
  select 'authenticated cannot INSERT prescriptions or medicine rows directly',
         not has_table_privilege('authenticated', 'public.prescriptions', 'INSERT')
         and not has_table_privilege('authenticated', 'public.prescription_medicines', 'INSERT'), ''
  union all
  select 'anon has no access to the three tables',
         not has_table_privilege('anon', 'public.medications', 'SELECT')
         and not has_table_privilege('anon', 'public.prescriptions', 'SELECT')
         and not has_table_privilege('anon', 'public.prescription_medicines', 'SELECT'), ''
  -- RPCs: callable by authenticated only, internal helpers by nobody
  union all
  select 'app RPCs executable by authenticated, not by anon',
         (select bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE') and not has_function_privilege('anon', p.oid, 'EXECUTE'))
            from pg_proc p where p.pronamespace = 'public'::regnamespace
             and p.proname in ('update_medication', 'update_medication_stock', 'delete_medication',
                               'save_prescription', 'delete_prescription', 'link_prescription_medicine')), ''
  union all
  select 'internal helpers not executable by authenticated',
         (select bool_and(not has_function_privilege('authenticated', p.oid, 'EXECUTE'))
            from pg_proc p where p.pronamespace = 'public'::regnamespace
             and p.proname in ('lock_medication_for_change', 'prescription_check_links', 'prescription_check_input',
                               'medication_check_schedule', 'medication_check_stock')), ''
  -- versions: Daniel's bump trigger, attachment_document_id NOT protected
  union all
  select 'shared triggers attached (insert defaults, protect columns, bump version)',
         (select count(*) from pg_trigger t where not t.tgisinternal and t.tgname in
           ('medications_10_insert_defaults', 'medications_20_protect_columns', 'medications_30_bump_version',
            'prescriptions_10_insert_defaults', 'prescriptions_20_protect_columns', 'prescriptions_30_bump_version')) = 6, ''
  union all
  select 'prescriptions protect_columns has no extra arguments (attachment changes allowed through the RPC)',
         (select t.tgnargs = 0 from pg_trigger t where t.tgname = 'prescriptions_20_protect_columns'), ''
)
select check_name, pass, detail from checks;
