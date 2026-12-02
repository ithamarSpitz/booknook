alter type public.resolve_status add value if not exists 'unlinked';

create table if not exists public.link_changes (
  id bigint generated always as identity primary key,
  simania_id integer not null references public.editions(simania_id),
  work_id_before uuid,
  work_id_after uuid,
  status_before public.resolve_status not null,
  status_after public.resolve_status not null,
  action text not null check (action in ('link', 'unlink', 'relink')),
  rule text not null,
  route text,
  evidence jsonb not null default '{}',
  matcher_version integer not null,
  run_id text not null,
  created_at timestamptz not null default now()
);

create index if not exists link_changes_run_id_idx
  on public.link_changes (run_id);

create table if not exists public.work_match_state (
  work_id uuid primary key references public.works(id) on delete cascade,
  matcher_version integer not null,
  matched_at timestamptz not null
);

alter table public.link_changes enable row level security;
alter table public.work_match_state enable row level security;

create or replace function public.reject_link_change_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using
    errcode = '55000',
    message = 'link_changes is append-only';
end;
$$;

drop trigger if exists link_changes_append_only on public.link_changes;
create trigger link_changes_append_only
before update or delete on public.link_changes
for each row execute function public.reject_link_change_mutation();

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'relink_job') then
    create role relink_job nologin;
  end if;
end;
$$;

revoke all on table public.link_changes, public.work_match_state
  from public, anon, authenticated;

grant select on table public.works, public.editions, public.author_names,
  public.authors, public.link_changes to relink_job;
grant update (work_id, resolve_status, resolved_at)
  on table public.editions to relink_job;
grant insert on table public.link_changes to relink_job;
grant select, insert, update on table public.work_match_state to relink_job;
grant usage on sequence public.link_changes_id_seq to relink_job;

do $$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'works'
       and policyname = 'works_select_relink_job'
  ) then
    execute 'create policy works_select_relink_job on public.works
      for select to relink_job using (true)';
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'editions'
       and policyname = 'editions_select_relink_job'
  ) then
    execute 'create policy editions_select_relink_job on public.editions
      for select to relink_job using (true)';
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'editions'
       and policyname = 'editions_update_relink_job'
  ) then
    execute 'create policy editions_update_relink_job on public.editions
      for update to relink_job using (true) with check (true)';
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'authors'
       and policyname = 'authors_select_relink_job'
  ) then
    execute 'create policy authors_select_relink_job on public.authors
      for select to relink_job using (true)';
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'author_names'
       and policyname = 'author_names_select_relink_job'
  ) then
    execute 'create policy author_names_select_relink_job on public.author_names
      for select to relink_job using (true)';
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'link_changes'
       and policyname = 'link_changes_select_relink_job'
  ) then
    execute 'create policy link_changes_select_relink_job on public.link_changes
      for select to relink_job using (true)';
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'link_changes'
       and policyname = 'link_changes_insert_relink_job'
  ) then
    execute 'create policy link_changes_insert_relink_job on public.link_changes
      for insert to relink_job with check (true)';
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'work_match_state'
       and policyname = 'work_match_state_select_relink_job'
  ) then
    execute 'create policy work_match_state_select_relink_job on public.work_match_state
      for select to relink_job using (true)';
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'work_match_state'
       and policyname = 'work_match_state_insert_relink_job'
  ) then
    execute 'create policy work_match_state_insert_relink_job on public.work_match_state
      for insert to relink_job with check (true)';
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'work_match_state'
       and policyname = 'work_match_state_update_relink_job'
  ) then
    execute 'create policy work_match_state_update_relink_job on public.work_match_state
      for update to relink_job using (true) with check (true)';
  end if;
end;
$$;
