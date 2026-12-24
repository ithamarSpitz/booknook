begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, aud, role, email, encrypted_password, raw_user_meta_data)
values
  ('90000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated',
   'fix-a@example.com', '', '{}'),
  ('90000000-0000-0000-0000-0000000000b2', 'authenticated', 'authenticated',
   'fix-b@example.com', '', '{}');

create temporary table fix_test_state (report_id uuid not null);
grant select, insert on fix_test_state to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', '90000000-0000-0000-0000-0000000000a1', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

insert into fix_test_state (report_id)
select public.create_fix_report('bug', 'Synthetic report', 'Initial message', null);

select is((select count(*) from public.fix_reports), 1::bigint,
  'user A can create and read a fix report through the RPC');
select is((select count(*) from public.fix_messages), 1::bigint,
  'the create RPC adds the first user message');

select set_config('request.jwt.claim.sub', '90000000-0000-0000-0000-0000000000b2', true);
select is((select count(*) from public.fix_reports), 0::bigint,
  'user B cannot read user A reports');
select is((select count(*) from public.fix_messages), 0::bigint,
  'user B cannot read user A messages');

reset role;
set local role anon;
select throws_ok($$select * from public.fix_reports$$, '42501', null,
  'anonymous clients cannot select fix reports');
select throws_ok($$select * from public.fix_messages$$, '42501', null,
  'anonymous clients cannot select fix messages');

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '90000000-0000-0000-0000-0000000000a1', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select throws_ok(
  $$update public.fix_reports set status = 'done'
      where id = (select report_id from fix_test_state)$$,
  '42501', null, 'a reader cannot update report status directly');
select throws_ok(
  $$insert into public.fix_messages (report_id, author, body)
      values ((select report_id from fix_test_state), 'operator', 'Forbidden')$$,
  '42501', null, 'a reader cannot insert an operator message');
select throws_ok(
  $$insert into public.fix_messages (report_id, author, body, image_path)
      values ((select report_id from fix_test_state), 'user', 'Wrong folder',
              '90000000-0000-0000-0000-0000000000b2/image.webp')$$,
  '42501', null, 'a reader cannot attach an image from another user folder');
select throws_ok(
  $$select public.approve_fix_proposal((select report_id from fix_test_state))$$,
  '22023', 'report is not awaiting approval',
  'approval is rejected unless the report is proposed');

reset role;
update public.fix_reports
   set status = 'proposed'
 where id = (select report_id from fix_test_state);
insert into public.fix_messages (report_id, author, kind, body, image_path)
values ((select report_id from fix_test_state), 'operator', 'proposal',
        'Synthetic proposal',
        '90000000-0000-0000-0000-0000000000a1/proposal.webp');
select isnt(
  (select last_operator_at from public.fix_reports
    where id = (select report_id from fix_test_state)),
  null::timestamptz,
  'an operator message sets last_operator_at');

set local role authenticated;
select set_config('request.jwt.claim.sub', '90000000-0000-0000-0000-0000000000a1', true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select lives_ok(
  $$select public.approve_fix_proposal((select report_id from fix_test_state))$$,
  'the owner can approve a proposed report');
select is(
  (select status::text from public.fix_reports
    where id = (select report_id from fix_test_state)),
  'approved', 'approval advances the report status');
select is(
  (select count(*) from public.fix_messages
    where report_id = (select report_id from fix_test_state)
      and author = 'user' and kind = 'approval'
      and body = 'אישרתי את ההצעה'),
  1::bigint, 'approval appends the fixed user message');

select set_config('request.jwt.claim.sub', '90000000-0000-0000-0000-0000000000b2', true);
select throws_ok(
  $$select public.mark_fix_report_seen((select report_id from fix_test_state))$$,
  'P0002', 'fix report not found',
  'a different reader cannot mark the report seen');

select set_config('request.jwt.claim.sub', '90000000-0000-0000-0000-0000000000a1', true);
select lives_ok(
  $$select public.mark_fix_report_seen((select report_id from fix_test_state))$$,
  'the owner can mark the report seen');
select isnt(
  (select user_seen_at from public.fix_reports
    where id = (select report_id from fix_test_state)),
  null::timestamptz, 'marking seen stores a timestamp');

reset role;
select is((select count(*) from storage.buckets where id = 'fix-images'),
  1::bigint, 'the fix image bucket exists');
select is((select public from storage.buckets where id = 'fix-images'),
  false, 'the fix image bucket is not public');

select * from finish();
rollback;
