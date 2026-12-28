-- Queue of Haifa/Tirat catalog lookups. Those catalogs accept only Israeli IP
-- addresses, so a worker outside Supabase serves them (docs/stock-worker.md).
create table public.stock_requests (
  id bigint generated always as identity primary key,
  key text not null,
  source text not null check (source in ('haifa-libraries', 'tirat-library')),
  simania_id bigint not null,
  title text not null,
  author text,
  requested_at timestamptz not null default now(),
  claimed_at timestamptz,
  done_at timestamptz
);

create index stock_requests_key_requested_idx
  on public.stock_requests (key, requested_at);

-- A claim is retried after a minute; a request older than two minutes is
-- abandoned, because no reader is still waiting for it.
create function public.claim_stock_request()
returns setof public.stock_requests
language sql
security definer
set search_path = ''
as $$
  update public.stock_requests
  set claimed_at = pg_catalog.now()
  where id = (
    select id
    from public.stock_requests
    where done_at is null
      and requested_at > pg_catalog.now() - interval '2 minutes'
      and (claimed_at is null or claimed_at < pg_catalog.now() - interval '1 minute')
    order by requested_at, id
    limit 1
    for update skip locked
  )
  returning *;
$$;

alter table public.stock_requests enable row level security;

revoke all on table public.stock_requests from public, anon, authenticated;
grant all on table public.stock_requests to service_role;
revoke all on sequence public.stock_requests_id_seq from public, anon, authenticated;
grant all on sequence public.stock_requests_id_seq to service_role;
revoke all on function public.claim_stock_request() from public, anon, authenticated;
grant execute on function public.claim_stock_request() to service_role;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
      and tablename = 'stock_requests'
  ) then
    alter publication supabase_realtime add table public.stock_requests;
  end if;
end
$$;
