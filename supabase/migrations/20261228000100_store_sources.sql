alter table public.stock_cache add column url text;

create table public.store_catalogs (
  source text primary key,
  items jsonb not null default '[]',
  fetched_at timestamptz,
  claimed_at timestamptz
);

create function public.claim_store_catalog_refresh(p_source text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed boolean;
begin
  perform pg_catalog.pg_advisory_xact_lock(20261228000100);

  insert into public.store_catalogs (source)
  values (p_source)
  on conflict (source) do nothing;

  update public.store_catalogs
  set claimed_at = pg_catalog.now()
  where source = p_source
    and (fetched_at is null or fetched_at < pg_catalog.now() - interval '24 hours')
    and (claimed_at is null or claimed_at < pg_catalog.now() - interval '5 minutes')
  returning true into claimed;

  return coalesce(claimed, false);
end;
$$;

alter table public.store_catalogs enable row level security;

revoke all on table public.store_catalogs from public, anon, authenticated;
grant all on table public.store_catalogs to service_role;
revoke all on function public.claim_store_catalog_refresh(text) from public, anon, authenticated;
grant execute on function public.claim_store_catalog_refresh(text) to service_role;
