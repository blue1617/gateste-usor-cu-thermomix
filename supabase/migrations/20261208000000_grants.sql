-- Newer Supabase projects don't grant table access to the API roles automatically.
-- Row-level security (previous migration) still decides which rows each person sees.

grant usage on schema public to authenticated, service_role;

grant select on
  public.staff_roles,
  public.consultants,
  public.raw_emails,
  public.orders,
  public.order_items,
  public.order_events,
  public.tickets,
  public.notices
to authenticated;

grant execute on function public.current_email(), public.is_manager(), public.my_consultant_keys() to authenticated;

-- The ingest Edge Function writes with the service role.
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
