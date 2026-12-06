begin;

create table public.booking_advance_order_reminders (
  booking_id uuid not null references public.function_room_bookings(id),
  booking_date date not null,
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  primary key (booking_id, booking_date)
);
alter table public.booking_advance_order_reminders enable row level security;
revoke all on public.booking_advance_order_reminders from public, anon, authenticated;
grant select, update on public.booking_advance_order_reminders to service_role;

create function public.claim_booking_advance_order_reminders()
returns table(booking_id uuid, booking_date date, customer_name text, email text,
  reference_code text, start_at timestamptz, end_at timestamptz)
language sql security definer set search_path = public as $$
  with target as (
    select (now() at time zone 'Asia/Manila')::date + 1 as day
  ), eligible as materialized (
    select b.id, t.day, b.customer_name, trim(b.email) as email,
      b.reference_code, b.start_at, b.end_at
    from public.function_room_bookings b cross join target t
    where b.start_at >= (t.day::timestamp at time zone 'Asia/Manila')
      and b.start_at < ((t.day + 1)::timestamp at time zone 'Asia/Manila')
      and b.status = 'confirmed' and b.package_id in (1, 2, 3)
      and b.payment_status = 'approved' and b.deposit_amount > 0
      and lower(trim(coalesce(b.payment_method, ''))) <> 'waived'
      and trim(b.email) ~ '^[^[:space:]@<>,;]+@[^[:space:]@<>,;]+\.[^[:space:]@<>,;]+$'
      and not exists (select 1 from public.booking_pos_settlements s where s.booking_id = b.id)
    for update of b
  ), claimed as (
    insert into public.booking_advance_order_reminders(booking_id, booking_date)
    select id, day from eligible
    on conflict on constraint booking_advance_order_reminders_pkey do nothing
    returning booking_id, booking_date
  )
  select e.id, e.day, e.customer_name, e.email, e.reference_code, e.start_at, e.end_at
  from eligible e join claimed c on c.booking_id = e.id and c.booking_date = e.day;
$$;
revoke all on function public.claim_booking_advance_order_reminders() from public, anon, authenticated;
grant execute on function public.claim_booking_advance_order_reminders() to service_role;
notify pgrst, 'reload schema';
commit;
