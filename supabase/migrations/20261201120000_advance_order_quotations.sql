begin;

create table public.advance_order_quotations (
  id uuid primary key default gen_random_uuid(),
  customer text not null check (char_length(btrim(customer)) between 1 and 120),
  store_id text,
  branch_name text,
  order_date date,
  order_time time,
  fulfillment text not null check (fulfillment in ('Pickup', 'Delivery', 'Dine-in', 'Function room')),
  notes text not null default '' check (char_length(notes) <= 1500),
  lines jsonb not null default '[]' check (jsonb_typeof(lines) = 'array'),
  updated_at timestamptz not null default clock_timestamp()
);

create index advance_order_quotations_recent_idx
  on public.advance_order_quotations (updated_at desc, id desc);

create function public.touch_advance_order_quotation()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
  return new;
end;
$$;

create trigger touch_advance_order_quotation
before update on public.advance_order_quotations
for each row execute function public.touch_advance_order_quotation();

alter table public.advance_order_quotations enable row level security;
revoke all on public.advance_order_quotations from public, anon, authenticated;
grant select, insert, update on public.advance_order_quotations to authenticated;

create policy advance_order_quotation_admin_access
on public.advance_order_quotations for all to authenticated
using ((select exists (
  select 1 from public.profiles
  where id = auth.uid() and replace(lower(role), '-', '_') in ('admin', 'super_admin')
)))
with check ((select exists (
  select 1 from public.profiles
  where id = auth.uid() and replace(lower(role), '-', '_') in ('admin', 'super_admin')
)));

commit;
