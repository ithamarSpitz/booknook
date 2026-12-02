begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.works (id, original_title) values
  ('42000000-0000-0000-0000-000000000001', 'Synthetic insert work');

set local role relink_job;

select is((
  with added as (
    insert into public.editions (simania_id, resolve_status, title)
    values (920001, 'pending', 'Synthetic inserted edition')
    returning 1
  ) select count(*) from added
), 1::bigint, 'the relink role inserts exactly one unlinked edition');

select throws_ok($$insert into public.editions
    (simania_id, work_id, resolve_status, title)
  values (920002, '42000000-0000-0000-0000-000000000001', 'pending',
    'Synthetic forbidden linked edition')$$,
  '42501', null, 'the relink role cannot insert an already linked edition');

select is((
  select count(*)
    from pg_class as c
    join pg_namespace as n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'p')
     and has_table_privilege('relink_job', c.oid, 'DELETE')
), 0::bigint, 'the relink role has no delete privilege on public tables');

reset role;
set local role anon;
select throws_ok($$insert into public.editions (simania_id, title)
  values (920003, 'Synthetic anonymous edition')$$,
  '42501', null, 'anonymous clients cannot insert editions');

reset role;
set local role authenticated;
select throws_ok($$insert into public.editions (simania_id, title)
  values (920004, 'Synthetic authenticated edition')$$,
  '42501', null, 'authenticated clients cannot insert editions');

reset role;
select * from finish();
rollback;
