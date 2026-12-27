begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select is((select count(*) from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public'
    and tablename = 'fix_reports'), 1::bigint,
  'fix_reports is published to supabase_realtime');
select is((select count(*) from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public'
    and tablename = 'fix_messages'), 1::bigint,
  'fix_messages is published to supabase_realtime');
select is((select relrowsecurity from pg_class
  where oid = 'public.fix_reports'::regclass), true,
  'RLS is still enabled on fix_reports');
select is((select relrowsecurity from pg_class
  where oid = 'public.fix_messages'::regclass), true,
  'RLS is still enabled on fix_messages');

select * from finish();
rollback;
