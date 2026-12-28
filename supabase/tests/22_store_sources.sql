begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_table('public', 'store_catalogs', 'store_catalogs exists');
select has_column('public', 'stock_cache', 'url', 'stock_cache.url exists');
select is(
  (select relrowsecurity from pg_class where oid = 'public.store_catalogs'::regclass),
  true,
  'RLS is enabled on store_catalogs'
);
select ok(not has_function_privilege(
  'authenticated', 'public.claim_store_catalog_refresh(text)', 'EXECUTE'
), 'authenticated cannot claim a catalog refresh');

set local role authenticated;
select throws_ok(
  $$select * from public.store_catalogs$$,
  '42501', null, 'authenticated cannot select store_catalogs'
);
reset role;

set local role service_role;
select ok(public.claim_store_catalog_refresh('synthetic'), 'first claim succeeds');
select ok(not public.claim_store_catalog_refresh('synthetic'), 'second claim within five minutes fails');

update public.store_catalogs
set fetched_at = now(), claimed_at = now() - interval '6 minutes'
where source = 'synthetic';
select ok(not public.claim_store_catalog_refresh('synthetic'), 'fresh catalog cannot be claimed');

update public.store_catalogs
set fetched_at = now() - interval '25 hours', claimed_at = now() - interval '6 minutes'
where source = 'synthetic';
select ok(public.claim_store_catalog_refresh('synthetic'), 'stale catalog can be claimed again');
reset role;

select * from finish();
rollback;
