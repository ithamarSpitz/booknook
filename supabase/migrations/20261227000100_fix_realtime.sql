-- Push fix reports and messages to Realtime subscribers. RLS is unchanged, so
-- readers only receive their own rows.
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'fix_reports'
  ) then
    alter publication supabase_realtime add table public.fix_reports;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'fix_messages'
  ) then
    alter publication supabase_realtime add table public.fix_messages;
  end if;
end
$$;
