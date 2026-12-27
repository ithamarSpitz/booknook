begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, aud, role, email, encrypted_password, raw_user_meta_data)
values ('91000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated',
        'fix-answered@example.com', '', '{}');

create temporary table fix_test_state (report_id uuid not null);
grant select, insert on fix_test_state to authenticated;

select ok('commented' = any (enum_range(null::public.fix_status)::text[]),
  'fix_status has commented');

set local role authenticated;
select set_config('request.jwt.claim.sub', '91000000-0000-0000-0000-0000000000a1', true);
select set_config('request.jwt.claim.role', 'authenticated', true);
insert into fix_test_state (report_id)
select public.create_fix_report('bug', 'Synthetic report', 'Initial message', null);

reset role;
update public.fix_reports set status = 'explained'
 where id = (select report_id from fix_test_state);
set local role authenticated;
select set_config('request.jwt.claim.sub', '91000000-0000-0000-0000-0000000000a1', true);
insert into public.fix_messages (report_id, author, kind, body)
values ((select report_id from fix_test_state), 'user', 'message', 'Comment on explained');
select is((select status::text from public.fix_reports
            where id = (select report_id from fix_test_state)),
  'explained', 'a reader message leaves a non-proposed status unchanged');

reset role;
insert into public.fix_messages (report_id, author, kind, body, image_path)
values ((select report_id from fix_test_state), 'operator', 'proposal', 'Proposal one',
        '91000000-0000-0000-0000-0000000000a1/p1.webp');
update public.fix_reports set status = 'proposed'
 where id = (select report_id from fix_test_state);
create temporary table op_before as
select last_operator_at from public.fix_reports
 where id = (select report_id from fix_test_state);
grant select on op_before to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', '91000000-0000-0000-0000-0000000000a1', true);
insert into public.fix_messages (report_id, author, kind, body)
values ((select report_id from fix_test_state), 'user', 'message', 'Reporter comment');
select is((select status::text from public.fix_reports
            where id = (select report_id from fix_test_state)),
  'commented', 'a reader message on a proposed report sets commented');
select is((select last_operator_at from public.fix_reports
            where id = (select report_id from fix_test_state)),
  (select last_operator_at from op_before),
  'a reader message does not change last_operator_at');
select throws_ok(
  $$select public.approve_fix_proposal((select report_id from fix_test_state))$$,
  '22023', 'report is not awaiting approval',
  'approval is refused on a commented report');

reset role;
insert into public.fix_messages (report_id, author, kind, body, image_path)
values ((select report_id from fix_test_state), 'operator', 'proposal', 'Proposal two',
        '91000000-0000-0000-0000-0000000000a1/p2.webp');
update public.fix_reports set status = 'proposed'
 where id = (select report_id from fix_test_state);
select isnt((select last_operator_at from public.fix_reports
              where id = (select report_id from fix_test_state)),
  null::timestamptz, 'an operator message still sets last_operator_at');

set local role authenticated;
select set_config('request.jwt.claim.sub', '91000000-0000-0000-0000-0000000000a1', true);
select lives_ok(
  $$select public.approve_fix_proposal((select report_id from fix_test_state))$$,
  'a newer proposal can be approved');

select * from finish();
rollback;
