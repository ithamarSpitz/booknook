create table public.stock_cache (
  key text primary key,
  status text not null check (status in ('ok', 'unknown')),
  places jsonb not null default '[]',
  fetched_at timestamptz not null default now()
);

create table public.stock_lookups (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  at timestamptz not null default now()
);

create index stock_lookups_user_at_idx on public.stock_lookups (user_id, at);

create function public.acquire_stock_lookup(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Serialize admission so concurrent isolates cannot exceed either limit.
  perform pg_catalog.pg_advisory_xact_lock(20261227000600);
  if (select count(*) >= 20 from public.stock_lookups
      where user_id = p_user_id and at >= pg_catalog.now() - interval '10 minutes')
    or (select count(*) >= 30 from public.stock_lookups
        where at >= pg_catalog.now() - interval '1 minute') then
    return false;
  end if;

  insert into public.stock_lookups (user_id) values (p_user_id);
  return true;
end;
$$;

alter table public.stock_cache enable row level security;
alter table public.stock_lookups enable row level security;

revoke all on table public.stock_cache, public.stock_lookups from public, anon, authenticated;
grant all on table public.stock_cache, public.stock_lookups to service_role;
revoke all on sequence public.stock_lookups_id_seq from public, anon, authenticated;
grant all on sequence public.stock_lookups_id_seq to service_role;
revoke all on function public.acquire_stock_lookup(uuid) from public, anon, authenticated;
grant execute on function public.acquire_stock_lookup(uuid) to service_role;
