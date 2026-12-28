begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

delete from public.stock_requests;

set local role authenticated;
select throws_ok(
  $$insert into public.stock_requests (key, source, simania_id, title)
    values ('simstores:1', 'simania-stores', 1, 'synthetic book')$$,
  '42501', null, 'authenticated cannot insert stock_requests'
);
reset role;

set local role service_role;
select throws_ok(
  $$insert into public.stock_requests (key, source, simania_id, title)
    values ('other:1', 'other-source', 1, 'synthetic unknown')$$,
  '23514', null, 'unknown source is rejected'
);

insert into public.stock_requests
  (key, source, simania_id, title, requested_at)
values
  ('simstores:10', 'simania-stores', 10, 'synthetic store book', now() - interval '10 seconds');

select results_eq(
  $$select key from public.claim_stock_request()$$,
  array['simstores:10'],
  'a simania-stores row inserts and is claimed by claim_stock_request()'
);
reset role;

select * from finish();
rollback;
