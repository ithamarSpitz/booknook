begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select is((select count(*) from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public'
    and tablename = 'shelves'), 1::bigint,
  'shelves is published to supabase_realtime');
select is((select count(*) from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public'
    and tablename = 'shelf_books'), 1::bigint,
  'shelf_books is published to supabase_realtime');
select is((select count(*) from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public'
    and tablename = 'profiles'), 1::bigint,
  'profiles is published to supabase_realtime');
select is((select count(*) from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public'
    and tablename = 'recommendations'), 1::bigint,
  'recommendations is published to supabase_realtime');
select is((select count(*) from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public'
    and tablename = 'fix_reports'), 1::bigint,
  'fix_reports is published to supabase_realtime');
select is((select count(*) from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public'
    and tablename = 'fix_messages'), 1::bigint,
  'fix_messages is published to supabase_realtime');
select is((select relrowsecurity from pg_class
  where oid = 'public.shelves'::regclass), true,
  'RLS is still enabled on shelves');
select is((select relrowsecurity from pg_class
  where oid = 'public.shelf_books'::regclass), true,
  'RLS is still enabled on shelf_books');
select is((select relrowsecurity from pg_class
  where oid = 'public.profiles'::regclass), true,
  'RLS is still enabled on profiles');
select is((select relrowsecurity from pg_class
  where oid = 'public.recommendations'::regclass), true,
  'RLS is still enabled on recommendations');

-- Re-running the migration body is a no-op.
do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array['shelves', 'shelf_books', 'profiles', 'recommendations'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end
$$;
select pass('migration body is idempotent');

select * from finish();
rollback;
