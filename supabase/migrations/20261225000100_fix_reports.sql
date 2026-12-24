create type public.fix_status as enum (
  'new', 'explained', 'proposed', 'approved', 'in_progress', 'done'
);

create table public.fix_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null check (kind in ('bug', 'suggestion')),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  status public.fix_status not null default 'new',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_operator_at timestamptz,
  user_seen_at timestamptz
);

create index fix_reports_user_updated_idx
  on public.fix_reports (user_id, updated_at desc);

create table public.fix_messages (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.fix_reports(id) on delete cascade,
  author text not null check (author in ('user', 'operator')),
  kind text not null default 'message'
    check (kind in ('message', 'proposal', 'approval', 'status')),
  body text not null default '' check (char_length(body) <= 4000),
  image_path text,
  created_at timestamptz not null default now(),
  check (body <> '' or image_path is not null)
);

create index fix_messages_report_created_idx
  on public.fix_messages (report_id, created_at);

create function public.touch_fix_report_from_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.fix_reports
     set updated_at = now(),
         last_operator_at = case
           when new.author = 'operator' then now()
           else last_operator_at
         end
   where id = new.report_id;
  return new;
end;
$$;

revoke all on function public.touch_fix_report_from_message()
  from public, anon, authenticated;

create trigger fix_messages_touch_report
after insert on public.fix_messages
for each row execute function public.touch_fix_report_from_message();

alter table public.fix_reports enable row level security;
alter table public.fix_messages enable row level security;

create policy fix_reports_select_own
on public.fix_reports for select to authenticated
using (user_id = auth.uid());

create policy fix_reports_insert_own_new
on public.fix_reports for insert to authenticated
with check (
  user_id = auth.uid()
  and status = 'new'::public.fix_status
  and last_operator_at is null
  and user_seen_at is null
);

create policy fix_messages_select_own_report
on public.fix_messages for select to authenticated
using (
  exists (
    select 1
      from public.fix_reports
     where fix_reports.id = fix_messages.report_id
       and fix_reports.user_id = auth.uid()
  )
);

create policy fix_messages_insert_own_user_message
on public.fix_messages for insert to authenticated
with check (
  author = 'user'
  and kind = 'message'
  and (image_path is null or left(image_path, length(auth.uid()::text) + 1) = auth.uid()::text || '/')
  and exists (
    select 1
      from public.fix_reports
     where fix_reports.id = fix_messages.report_id
       and fix_reports.user_id = auth.uid()
  )
);

revoke all on table public.fix_reports, public.fix_messages
  from public, anon, authenticated;
grant all on table public.fix_reports, public.fix_messages to service_role;
grant select, insert on table public.fix_reports, public.fix_messages to authenticated;

create function public.create_fix_report(
  p_kind text,
  p_title text,
  p_body text,
  p_image_path text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_report_id uuid;
begin
  if v_user is null then
    raise insufficient_privilege using message = 'authentication required';
  end if;
  if p_image_path is not null
     and left(p_image_path, length(v_user::text) + 1) <> v_user::text || '/' then
    raise exception using errcode = '22023', message = 'invalid fix image path';
  end if;

  insert into public.fix_reports (user_id, kind, title)
  values (v_user, p_kind, p_title)
  returning id into v_report_id;

  insert into public.fix_messages (report_id, author, kind, body, image_path)
  values (v_report_id, 'user', 'message', p_body, p_image_path);

  return v_report_id;
end;
$$;

create function public.approve_fix_proposal(p_report_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise insufficient_privilege using message = 'authentication required';
  end if;

  update public.fix_reports
     set status = 'approved'
   where id = p_report_id
     and user_id = v_user
     and status = 'proposed';
  if not found then
    raise exception using errcode = '22023', message = 'report is not awaiting approval';
  end if;

  insert into public.fix_messages (report_id, author, kind, body)
  values (p_report_id, 'user', 'approval', 'אישרתי את ההצעה');
end;
$$;

create function public.mark_fix_report_seen(p_report_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise insufficient_privilege using message = 'authentication required';
  end if;

  update public.fix_reports
     set user_seen_at = now()
   where id = p_report_id
     and user_id = v_user;
  if not found then
    raise no_data_found using message = 'fix report not found';
  end if;
end;
$$;

revoke all on function public.create_fix_report(text, text, text, text),
  public.approve_fix_proposal(uuid), public.mark_fix_report_seen(uuid)
  from public, anon, authenticated;
grant execute on function public.create_fix_report(text, text, text, text),
  public.approve_fix_proposal(uuid), public.mark_fix_report_seen(uuid)
  to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'fix-images',
  'fix-images',
  false,
  5242880,
  array['image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do nothing;

create policy fix_images_select_own
on storage.objects for select to authenticated
using (
  bucket_id = 'fix-images'
  and (storage.foldername(name))[1] = auth.uid()::text
);

create policy fix_images_insert_own
on storage.objects for insert to authenticated
with check (
  bucket_id = 'fix-images'
  and (storage.foldername(name))[1] = auth.uid()::text
);
