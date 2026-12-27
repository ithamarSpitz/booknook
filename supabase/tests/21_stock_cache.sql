begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_table('public', 'stock_cache', 'stock_cache exists');
select has_table('public', 'stock_lookups', 'stock_lookups exists');
select is(
  (select relrowsecurity from pg_class where oid = 'public.stock_cache'::regclass),
  true,
  'RLS is enabled on stock_cache'
);
select is(
  (select relrowsecurity from pg_class where oid = 'public.stock_lookups'::regclass),
  true,
  'RLS is enabled on stock_lookups'
);
select ok(not has_function_privilege(
  'authenticated', 'public.acquire_stock_lookup(uuid)', 'EXECUTE'
), 'authenticated cannot acquire a stock lookup');
select ok(has_function_privilege(
  'service_role', 'public.acquire_stock_lookup(uuid)', 'EXECUTE'
), 'service role can acquire a stock lookup');

set local role authenticated;
select throws_ok(
  $$select * from public.stock_cache$$,
  '42501', null, 'authenticated cannot select stock_cache'
);
select throws_ok(
  $$insert into public.stock_cache (key, status) values ('synthetic', 'ok')$$,
  '42501', null, 'authenticated cannot insert stock_cache'
);
select throws_ok(
  $$select * from public.stock_lookups$$,
  '42501', null, 'authenticated cannot select stock_lookups'
);
select throws_ok(
  $$insert into public.stock_lookups (user_id)
      values ('00000000-0000-0000-0000-000000000001')$$,
  '42501', null, 'authenticated cannot insert stock_lookups'
);

reset role;

set local role service_role;
select is(
  (
    with admissions as materialized (
      select public.acquire_stock_lookup('00000000-0000-0000-0000-000000000001') accepted
      from generate_series(1, 21)
    )
    select count(*)
    from admissions
    where accepted
  ),
  20::bigint,
  'rate-limit admission permits only twenty lookups per user'
);
reset role;

select * from finish();
rollback;
