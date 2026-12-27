begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, aud, role, email, encrypted_password, raw_user_meta_data)
values
  ('91000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated',
   'multi-a@example.com', '', '{}'),
  ('91000000-0000-0000-0000-0000000000b2', 'authenticated', 'authenticated',
   'multi-b@example.com', '', '{}');

create temporary table multi_state (report_id uuid not null);
grant select, insert on multi_state to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', '91000000-0000-0000-0000-0000000000a1', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

insert into multi_state (report_id)
select public.create_fix_report('bug', 'Synthetic', 'First', null);

select lives_ok(
  $$insert into public.fix_messages (report_id, author, body, image_paths)
      values ((select report_id from multi_state), 'user', 'three',
        array['91000000-0000-0000-0000-0000000000a1/r/1.png',
              '91000000-0000-0000-0000-0000000000a1/r/2.png',
              '91000000-0000-0000-0000-0000000000a1/r/3.png'])$$,
  'three own-folder paths insert');
select throws_ok(
  $$insert into public.fix_messages (report_id, author, body, image_paths)
      values ((select report_id from multi_state), 'user', 'six',
        array['91000000-0000-0000-0000-0000000000a1/r/1.png',
              '91000000-0000-0000-0000-0000000000a1/r/2.png',
              '91000000-0000-0000-0000-0000000000a1/r/3.png',
              '91000000-0000-0000-0000-0000000000a1/r/4.png',
              '91000000-0000-0000-0000-0000000000a1/r/5.png',
              '91000000-0000-0000-0000-0000000000a1/r/6.png'])$$,
  '23514', null, 'six paths are rejected');
select throws_ok(
  $$insert into public.fix_messages (report_id, author, body, image_paths)
      values ((select report_id from multi_state), 'user', 'mixed',
        array['91000000-0000-0000-0000-0000000000a1/r/1.png',
              '91000000-0000-0000-0000-0000000000b2/r/2.png'])$$,
  '42501', null, 'a path in another user folder is rejected');
select lives_ok(
  $$insert into public.fix_messages (report_id, author, body, image_path)
      values ((select report_id from multi_state), 'user', '',
              '91000000-0000-0000-0000-0000000000a1/r/legacy.png')$$,
  'a legacy single-image message still inserts');
select is(
  (select count(*) from public.fix_messages
    where image_path is not null and image_paths is null),
  1::bigint, 'the legacy row reads back with image_paths null');

select lives_ok(
  $$select public.create_fix_report('suggestion', 'Two', 'Body', null,
      array['91000000-0000-0000-0000-0000000000a1/p/1.png',
            '91000000-0000-0000-0000-0000000000a1/p/2.webp'])$$,
  'create_fix_report accepts two paths');
select is(
  (select cardinality(image_paths) from public.fix_messages
    where body = 'Body'),
  2, 'both paths are stored');
select is(
  (select image_path from public.fix_messages where body = 'Body'),
  '91000000-0000-0000-0000-0000000000a1/p/1.png',
  'image_path defaults to the first path');
select throws_ok(
  $$select public.create_fix_report('bug', 'Six', 'Body6', null,
      array['91000000-0000-0000-0000-0000000000a1/p/1.png',
            '91000000-0000-0000-0000-0000000000a1/p/2.png',
            '91000000-0000-0000-0000-0000000000a1/p/3.png',
            '91000000-0000-0000-0000-0000000000a1/p/4.png',
            '91000000-0000-0000-0000-0000000000a1/p/5.png',
            '91000000-0000-0000-0000-0000000000a1/p/6.png'])$$,
  '22023', 'too many fix images', 'create_fix_report rejects six paths');
select throws_ok(
  $$select public.create_fix_report('bug', 'Other', 'BodyX', null,
      array['91000000-0000-0000-0000-0000000000b2/p/1.png'])$$,
  '22023', 'invalid fix image path', 'create_fix_report rejects another user folder');

reset role;
select is((select count(*) from pg_policies
            where schemaname = 'storage' and tablename = 'objects'
              and policyname in ('fix_images_select_own', 'fix_images_insert_own')),
  2::bigint, 'the storage policies are unchanged');
select is((select relrowsecurity from pg_class where oid = 'public.fix_messages'::regclass),
  true, 'RLS is still enabled on fix_messages');

select * from finish();
rollback;
