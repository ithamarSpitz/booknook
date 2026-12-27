-- A reporter message after a proposal answers it: the report moves to 'commented'.
create or replace function public.touch_fix_report_from_message()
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
         end,
         status = case
           when new.author = 'user' and new.kind = 'message' and status = 'proposed'
             then 'commented'::public.fix_status
           else status
         end
   where id = new.report_id;
  return new;
end;
$$;

revoke all on function public.touch_fix_report_from_message()
  from public, anon, authenticated;

-- Backfill (rule over all rows): proposed reports whose latest reporter message
-- is later than their latest proposal.
update public.fix_reports r
   set status = 'commented'
 where r.status = 'proposed'
   and (select max(m.created_at) from public.fix_messages m
         where m.report_id = r.id and m.author = 'user' and m.kind = 'message')
     > (select max(p.created_at) from public.fix_messages p
         where p.report_id = r.id and p.author = 'operator' and p.kind = 'proposal');
