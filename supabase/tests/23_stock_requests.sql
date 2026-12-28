begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select has_table('public', 'stock_requests', 'stock_requests exists');
select is(
  (select relrowsecurity from pg_class where oid = 'public.stock_requests'::regclass),
  true,
  'RLS is enabled on stock_requests'
);
select ok(not has_function_privilege(
  'authenticated', 'public.claim_stock_request()', 'EXECUTE'
), 'authenticated cannot claim a stock request');
select ok(has_function_privilege(
  'service_role', 'public.claim_stock_request()', 'EXECUTE'
), 'service role can claim a stock request');
select is((select count(*) from pg_publication_tables
  where pubname = 'supabase_realtime' and schemaname = 'public'
    and tablename = 'stock_requests'), 1::bigint,
  'stock_requests is published to supabase_realtime');

set local role authenticated;
select throws_ok(
  $$select * from public.stock_requests$$,
  '42501', null, 'authenticated cannot select stock_requests'
);
select throws_ok(
  $$select * from public.claim_stock_request()$$,
  '42501', null, 'authenticated cannot execute the claim'
);
reset role;

-- Only the rows of this test take part; the transaction is rolled back.
delete from public.stock_requests;

insert into public.stock_requests
  (key, source, simania_id, title, requested_at, done_at)
values
  ('haifa:1', 'haifa-libraries', 1, 'synthetic expired', now() - interval '3 minutes', null),
  ('haifa:2', 'haifa-libraries', 2, 'synthetic done', now() - interval '90 seconds', now()),
  ('haifa:3', 'haifa-libraries', 3, 'synthetic eligible', now() - interval '10 seconds', null);

set local role service_role;
select results_eq(
  $$select key from public.claim_stock_request()$$,
  array['haifa:3'],
  'only the open recent request is claimed'
);
select is_empty(
  $$select * from public.claim_stock_request()$$,
  'a second immediate claim returns nothing'
);

insert into public.stock_requests
  (key, source, simania_id, title, requested_at)
values
  ('tirat:5', 'tirat-library', 5, 'synthetic newer', now() - interval '20 seconds'),
  ('tirat:4', 'tirat-library', 4, 'synthetic older', now() - interval '40 seconds');

select results_eq(
  $$select key from public.claim_stock_request()$$,
  array['tirat:4'],
  'the oldest eligible request is claimed first'
);
select results_eq(
  $$select key from public.claim_stock_request()$$,
  array['tirat:5'],
  'the next claim takes the next request'
);

update public.stock_requests
set claimed_at = now() - interval '2 minutes'
where key = 'haifa:3';
select results_eq(
  $$select key from public.claim_stock_request()$$,
  array['haifa:3'],
  'a claim older than a minute is retried'
);
reset role;

select * from finish();
rollback;
