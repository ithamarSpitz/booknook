begin;
create extension if not exists pgtap with schema extensions;
-- Test-only: this grant is inside this test's own transaction and is rolled
-- back by the final rollback, so it never reaches a real database. pgTAP's
-- functions live in extensions.
grant usage on schema extensions to relink_job;
-- Test-only: the test DB user isn't a member of relink_job; this membership
-- grant is rolled back by the final rollback.
grant relink_job to current_user;
select no_plan();

select lives_ok($$select 'unlinked'::public.resolve_status$$,
  'unlinked is a valid resolve status');

insert into public.works (id, original_title) values
  ('41000000-0000-0000-0000-000000000001', 'Synthetic work before'),
  ('41000000-0000-0000-0000-000000000002', 'Synthetic work after');
insert into public.editions (simania_id, work_id, title)
values (0, '41000000-0000-0000-0000-000000000001', 'Synthetic edition');

insert into public.link_changes (
  simania_id, work_id_before, work_id_after, status_before, status_after,
  action, rule, matcher_version, run_id
) values (
  0, '41000000-0000-0000-0000-000000000001',
  '41000000-0000-0000-0000-000000000002', 'pending', 'unlinked',
  'unlink', 'synthetic_rule', 1, 'append-only-test'
);
select throws_ok($$update public.link_changes set rule = 'changed'$$,
  '55000', 'link_changes is append-only',
  'link change rows reject updates');
select throws_ok($$delete from public.link_changes$$,
  '55000', 'link_changes is append-only',
  'link change rows reject deletes');

set local role relink_job;

select results_eq(
  $$with changed as (
      update public.editions
         set work_id = '41000000-0000-0000-0000-000000000002',
             resolve_status = 'unlinked',
             resolved_at = now()
       where simania_id = 0
       returning 1
    ) select count(*)::bigint from changed$$,
  $$values (1::bigint)$$,
  'the relink role updates exactly one edition');
select is((select work_id from public.editions where simania_id = 0),
  '41000000-0000-0000-0000-000000000002'::uuid,
  'the relink role stores the new work id');
select throws_ok($$update public.editions set title = 'Forbidden' where simania_id = 0$$,
  '42501', null, 'the relink role cannot update edition titles');

select is((
  with added as (
    insert into public.link_changes (
      simania_id, work_id_before, work_id_after, status_before, status_after,
      action, rule, route, evidence, matcher_version, run_id
    ) values (
      0, '41000000-0000-0000-0000-000000000001',
      '41000000-0000-0000-0000-000000000002', 'pending', 'unlinked',
      'unlink', 'synthetic_rule', 'synthetic_route', '{}', 2, 'live-test'
    ) returning 1
  ) select count(*) from added
), 1::bigint, 'the relink role appends exactly one link change');

select is((
  with added as (
    insert into public.work_match_state (work_id, matcher_version, matched_at)
    values ('41000000-0000-0000-0000-000000000002', 2, now())
    returning 1
  ) select count(*) from added
), 1::bigint, 'the relink role inserts exactly one matcher state');
select is((
  with changed as (
    update public.work_match_state
       set matcher_version = 3, matched_at = now()
     where work_id = '41000000-0000-0000-0000-000000000002'
     returning 1
  ) select count(*) from changed
), 1::bigint, 'the relink role updates exactly one matcher state');

select throws_ok($$select * from public.shelf_books$$,
  '42501', null, 'the relink role cannot read shelf books');
select throws_ok($$update public.shelf_books set position = position$$,
  '42501', null, 'the relink role cannot update shelf books');

reset role;
select is((select rolbypassrls from pg_roles where rolname = 'relink_job'),
  false, 'the relink role does not bypass row security');

set local role anon;
select throws_ok($$select * from public.link_changes$$,
  '42501', null, 'anonymous clients cannot read link changes');
select throws_ok($$insert into public.link_changes
    (simania_id, status_before, status_after, action, rule, matcher_version, run_id)
  values (0, 'pending', 'unlinked', 'unlink', 'forbidden', 1, 'forbidden')$$,
  '42501', null, 'anonymous clients cannot insert link changes');
select throws_ok($$update public.link_changes set rule = rule$$,
  '42501', null, 'anonymous clients cannot update link changes');
select throws_ok($$select * from public.work_match_state$$,
  '42501', null, 'anonymous clients cannot read matcher state');
select throws_ok($$insert into public.work_match_state
    (work_id, matcher_version, matched_at)
  values ('41000000-0000-0000-0000-000000000001', 1, now())$$,
  '42501', null, 'anonymous clients cannot insert matcher state');
select throws_ok($$update public.work_match_state set matcher_version = matcher_version$$,
  '42501', null, 'anonymous clients cannot update matcher state');
select throws_ok($$update public.editions set work_id = null where simania_id = 0$$,
  '42501', null, 'anonymous clients cannot update edition links');

reset role;
set local role authenticated;
select throws_ok($$select * from public.link_changes$$,
  '42501', null, 'authenticated clients cannot read link changes');
select throws_ok($$insert into public.link_changes
    (simania_id, status_before, status_after, action, rule, matcher_version, run_id)
  values (0, 'pending', 'unlinked', 'unlink', 'forbidden', 1, 'forbidden')$$,
  '42501', null, 'authenticated clients cannot insert link changes');
select throws_ok($$update public.link_changes set rule = rule$$,
  '42501', null, 'authenticated clients cannot update link changes');
select throws_ok($$select * from public.work_match_state$$,
  '42501', null, 'authenticated clients cannot read matcher state');
select throws_ok($$insert into public.work_match_state
    (work_id, matcher_version, matched_at)
  values ('41000000-0000-0000-0000-000000000001', 1, now())$$,
  '42501', null, 'authenticated clients cannot insert matcher state');
select throws_ok($$update public.work_match_state set matcher_version = matcher_version$$,
  '42501', null, 'authenticated clients cannot update matcher state');
select throws_ok($$update public.editions set work_id = null where simania_id = 0$$,
  '42501', null, 'authenticated clients cannot update edition links');

reset role;
select * from finish();
rollback;
