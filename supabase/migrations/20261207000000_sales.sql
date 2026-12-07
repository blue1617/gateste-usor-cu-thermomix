-- Sales app: orders, delivery status, tickets and notices read from the Vorwerk emails.
-- Who sees what is enforced here with row-level security:
--   consultant      -> only orders and notices where the consultant name maps to their login email
--   team_leader/bm  -> everything (rows in public.staff_roles)
-- The ingest Edge Function writes with the service role key, which bypasses RLS.

-- People ---------------------------------------------------------------------------------------

create table public.staff_roles (
  email text primary key check (email = lower(email)),
  role text not null check (role in ('team_leader', 'branch_manager')),
  full_name text
);

-- Maps the name Vorwerk writes after "Bună ziua" to the consultant's login email.
-- Filled automatically by the ingest function when an email makes it unambiguous;
-- managers can correct rows in the Supabase table editor.
create table public.consultants (
  name_key text primary key,               -- see nameKey() in parse-vorwerk-email.ts
  display_name text not null,
  email text check (email = lower(email)),
  email_confirmed boolean not null default false, -- true once a manager has checked the mapping
  created_at timestamptz not null default now()
);
create index consultants_email_idx on public.consultants (email);

-- Raw emails (kept so everything can be re-parsed later) ------------------------------------------

create table public.raw_emails (
  gmail_message_id text primary key,
  gmail_thread_id text,
  from_address text not null,
  to_addresses text,
  cc_addresses text,
  subject text not null,
  received_at timestamptz not null,
  plain_body text not null,
  kind text not null,
  parsed jsonb,
  error text,
  processed_at timestamptz not null default now()
);

-- Orders -------------------------------------------------------------------------------------------

create table public.orders (
  order_number text primary key,
  consultant_key text references public.consultants (name_key) on update cascade,
  customer_name text,
  customer_email text,
  customer_phone text,
  delivery_address text,
  total numeric(12, 2),
  currency text,
  ordered_at timestamptz,
  shipped_at timestamptz,
  delivered_at timestamptz,
  status text not null default 'ordered' check (status in ('ordered', 'shipped', 'delivered')),
  updated_at timestamptz not null default now()
);
create index orders_consultant_idx on public.orders (consultant_key);
create index orders_ordered_at_idx on public.orders (ordered_at desc);

create table public.order_items (
  order_number text not null references public.orders (order_number) on delete cascade,
  position int not null,
  name text not null,
  sku text not null,
  quantity int not null,
  price numeric(12, 2),
  primary key (order_number, position)
);

create table public.order_events (
  id bigint generated always as identity primary key,
  order_number text not null references public.orders (order_number) on delete cascade,
  kind text not null check (kind in ('ordered', 'shipped', 'delivered')),
  occurred_at timestamptz not null,
  gmail_message_id text not null references public.raw_emails (gmail_message_id),
  unique (gmail_message_id)
);
create index order_events_order_idx on public.order_events (order_number);

-- Tickets and notices ------------------------------------------------------------------------------

create table public.tickets (
  id bigint generated always as identity primary key,
  ticket_number text,
  subject text not null,
  order_numbers text[] not null default '{}',
  received_at timestamptz not null,
  gmail_message_id text not null unique references public.raw_emails (gmail_message_id)
);
create index tickets_number_idx on public.tickets (ticket_number);

create table public.notices (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('assigned')),
  consultant_key text references public.consultants (name_key) on update cascade,
  subject text not null,
  body text not null,
  received_at timestamptz not null,
  gmail_message_id text not null unique references public.raw_emails (gmail_message_id)
);

-- Access helpers -----------------------------------------------------------------------------------

create or replace function public.current_email() returns text
language sql stable as $$ select lower(coalesce(auth.jwt() ->> 'email', '')) $$;

create or replace function public.is_manager() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff_roles where email = public.current_email())
$$;

create or replace function public.my_consultant_keys() returns setof text
language sql stable security definer set search_path = public as $$
  -- Only mappings a manager has confirmed, so a wrong automatic guess never shows sales to the wrong person.
  select name_key from public.consultants where email = public.current_email() and email_confirmed
$$;

-- Row-level security -------------------------------------------------------------------------------

alter table public.staff_roles enable row level security;
alter table public.consultants enable row level security;
alter table public.raw_emails enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.order_events enable row level security;
alter table public.tickets enable row level security;
alter table public.notices enable row level security;

create policy "own role" on public.staff_roles for select to authenticated
  using (email = public.current_email() or public.is_manager());

create policy "own or managers" on public.consultants for select to authenticated
  using (email = public.current_email() or public.is_manager());

create policy "managers" on public.raw_emails for select to authenticated using (public.is_manager());

create policy "own or managers" on public.orders for select to authenticated
  using (public.is_manager() or consultant_key in (select public.my_consultant_keys()));

create policy "own or managers" on public.order_items for select to authenticated
  using (exists (select 1 from public.orders o where o.order_number = order_items.order_number));

create policy "own or managers" on public.order_events for select to authenticated
  using (exists (select 1 from public.orders o where o.order_number = order_events.order_number));

create policy "managers" on public.tickets for select to authenticated using (public.is_manager());

create policy "own or managers" on public.notices for select to authenticated
  using (public.is_manager() or consultant_key in (select public.my_consultant_keys()));

-- Managers fix consultant emails in the table editor (service role) for now; no write policies.
