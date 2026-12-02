grant insert (
  simania_id, resolve_status, title, author, translator, publisher, series,
  category, year, pages, description, cover_url, simania_rating,
  simania_rating_count, details_at
) on table public.editions to relink_job;

do $$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'editions'
       and policyname = 'editions_insert_relink_job'
  ) then
    execute 'create policy editions_insert_relink_job on public.editions
      for insert to relink_job with check (work_id is null)';
  end if;
end;
$$;
