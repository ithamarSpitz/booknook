-- Fix-page messages take up to 5 images. `image_path` stays for old rows and old readers.
alter table public.fix_messages add column image_paths text[];

alter table public.fix_messages
  add constraint fix_messages_image_paths_check
  check (
    image_paths is null
    or (cardinality(image_paths) between 1 and 5 and array_position(image_paths, null) is null)
  );

-- Replace the body-or-image check (name found in the catalog) with one that also counts image_paths.
do $$
declare
  v_name text;
begin
  for v_name in
    select c.conname
      from pg_constraint c
     where c.conrelid = 'public.fix_messages'::regclass
       and c.contype = 'c'
       and pg_get_constraintdef(c.oid) ilike '%image_path%'
       and pg_get_constraintdef(c.oid) ilike '%body%'
       and pg_get_constraintdef(c.oid) not ilike '%image_paths%'
  loop
    execute format('alter table public.fix_messages drop constraint %I', v_name);
  end loop;
end;
$$;

alter table public.fix_messages
  add constraint fix_messages_body_or_image_check
  check (body <> '' or image_path is not null or image_paths is not null);

drop policy fix_messages_insert_own_user_message on public.fix_messages;
create policy fix_messages_insert_own_user_message
on public.fix_messages for insert to authenticated
with check (
  author = 'user'
  and kind = 'message'
  and (image_path is null or left(image_path, length(auth.uid()::text) + 1) = auth.uid()::text || '/')
  and (
    image_paths is null
    or not exists (
      select 1
        from unnest(image_paths) p
       where left(p, length(auth.uid()::text) + 1) <> auth.uid()::text || '/'
    )
  )
  and exists (
    select 1
      from public.fix_reports
     where fix_reports.id = fix_messages.report_id
       and fix_reports.user_id = auth.uid()
  )
);

drop function public.create_fix_report(text, text, text, text);
create function public.create_fix_report(
  p_kind text,
  p_title text,
  p_body text,
  p_image_path text default null,
  p_image_paths text[] default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_prefix text;
  v_paths text[] := nullif(p_image_paths, '{}');
  v_report_id uuid;
  v_path text;
begin
  if v_user is null then
    raise insufficient_privilege using message = 'authentication required';
  end if;
  v_prefix := v_user::text || '/';
  if v_paths is not null and cardinality(v_paths) > 5 then
    raise exception using errcode = '22023', message = 'too many fix images';
  end if;
  if p_image_path is not null and left(p_image_path, length(v_prefix)) <> v_prefix then
    raise exception using errcode = '22023', message = 'invalid fix image path';
  end if;
  if v_paths is not null then
    foreach v_path in array v_paths loop
      if v_path is null or left(v_path, length(v_prefix)) <> v_prefix then
        raise exception using errcode = '22023', message = 'invalid fix image path';
      end if;
    end loop;
  end if;

  insert into public.fix_reports (user_id, kind, title)
  values (v_user, p_kind, p_title)
  returning id into v_report_id;

  insert into public.fix_messages (report_id, author, kind, body, image_path, image_paths)
  values (v_report_id, 'user', 'message', p_body,
          coalesce(p_image_path, v_paths[1]), v_paths);

  return v_report_id;
end;
$$;

revoke all on function public.create_fix_report(text, text, text, text, text[])
  from public, anon, authenticated;
grant execute on function public.create_fix_report(text, text, text, text, text[])
  to authenticated;
