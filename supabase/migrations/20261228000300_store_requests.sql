-- Allow simania-stores in public.stock_requests alongside the library sources.
alter table public.stock_requests
  drop constraint if exists stock_requests_source_check;

alter table public.stock_requests
  add constraint stock_requests_source_check
  check (source in ('haifa-libraries', 'tirat-library', 'simania-stores'));
