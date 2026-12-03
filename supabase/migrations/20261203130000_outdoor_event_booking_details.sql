begin;

alter table public.outdoor_event_bookings
  add column user_id uuid references auth.users(id) on delete set null,
  add column email text,
  add column deposit_amount numeric(12,2) check (deposit_amount >= 0 and deposit_amount <> 'NaN'::numeric),
  add column payment_method text check (payment_method in ('Cash', 'Card', 'QRPH', 'Waived')),
  add column payment_status text check (payment_status in ('cash_pending', 'submitted', 'approved', 'waived'));

create function public.create_outdoor_event_booking_details(p_booking jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  requester_role text;
  customer_id uuid;
  booking_email text;
  booking_method text;
  booking_deposit numeric;
  booking_id uuid;
begin
  select lower(role) into requester_role from public.profiles where id = auth.uid();
  if requester_role is null or requester_role not in ('cashier', 'admin', 'super_admin') then
    raise exception using errcode = '42501', message = 'Booking access is required.';
  end if;

  customer_id := (p_booking->>'user_id')::uuid;
  booking_email := btrim(p_booking->>'email');
  booking_method := p_booking->>'payment_method';
  booking_deposit := (p_booking->>'deposit_amount')::numeric;

  if customer_id is not null and not exists (
    select 1 from auth.users u join public.profiles p on p.id = u.id
    where u.id = customer_id and u.email_confirmed_at is not null
      and lower(p.role) in ('customer', 'admin', 'super_admin')
  ) then
    raise exception using errcode = '22023', message = 'Select a confirmed customer account.';
  end if;

  if booking_email is null or length(booking_email) > 254 or booking_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception using errcode = '22023', message = 'Enter a valid email address.';
  end if;
  if booking_method is null or booking_method not in ('Cash', 'Card', 'QRPH', 'Waived') then
    raise exception using errcode = '22023', message = 'Choose a payment method.';
  end if;
  if booking_deposit is null or booking_deposit not between 0 and 9999999999.99
    or booking_deposit <> round(booking_deposit, 2) then
    raise exception using errcode = '22023', message = 'Enter a valid deposit amount with up to two decimal places.';
  end if;

  booking_id := public.create_outdoor_event_booking(
    p_booking->>'customer_name', p_booking->>'event_type', p_booking->>'contact_number',
    (p_booking->>'guest_count')::integer, (p_booking->>'start_at')::timestamptz,
    (p_booking->>'end_at')::timestamptz
  );

  update public.outdoor_event_bookings
  set user_id = customer_id, email = booking_email, deposit_amount = booking_deposit,
      payment_method = booking_method,
      payment_status = case
        when booking_method = 'Waived' then 'waived'
        when requester_role <> 'cashier' and p_booking->>'manual_payment_review' = 'approved' then 'approved'
        when booking_method = 'Cash' then 'cash_pending'
        else 'submitted'
      end,
      status = case when requester_role <> 'cashier' and p_booking->>'status' = 'confirmed'
        then 'confirmed' else 'pending' end
  where id = booking_id;

  return booking_id;
end;
$$;

revoke all on function public.create_outdoor_event_booking_details(jsonb) from public, anon;
grant execute on function public.create_outdoor_event_booking_details(jsonb) to authenticated;

create or replace function public.list_outdoor_event_calendar(p_start_date date, p_end_date date)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  requester_role text;
  requester_has_store boolean;
  result json;
begin
  select lower(role), store_id is not null into requester_role, requester_has_store
  from public.profiles where id = auth.uid();

  if requester_role is null or (
    requester_role not in ('cashier', 'admin', 'super_admin') and
    not (requester_role in ('kds', 'kitchen') and requester_has_store)
  ) then
    raise exception using errcode = '42501', message = 'Booking calendar access is required.';
  end if;

  if p_start_date is null or p_end_date is null or not isfinite(p_start_date)
    or not isfinite(p_end_date) or p_end_date - p_start_date not between 1 and 42 then
    raise exception using errcode = '22023', message = 'Calendar date range must be between 1 and 42 days.';
  end if;

  select coalesce(json_agg(json_build_object(
    'id', b.id, 'customer_name', b.customer_name, 'event_type', b.event_type,
    'contact_number', case when requester_role in ('admin', 'super_admin') then b.contact_number end,
    'email', case when requester_role in ('admin', 'super_admin') then b.email end,
    'deposit_amount', case when requester_role in ('admin', 'super_admin') then b.deposit_amount end,
    'payment_method', case when requester_role in ('admin', 'super_admin') then b.payment_method end,
    'payment_status', case when requester_role in ('admin', 'super_admin') then b.payment_status end,
    'business_date', (b.start_at at time zone 'Asia/Manila')::date,
    'start_at', b.start_at, 'end_at', b.end_at, 'guest_count', b.guest_count,
    'status', b.status
  ) order by b.start_at), '[]'::json)
  into result
  from public.outdoor_event_bookings b
  where b.status in ('pending', 'confirmed')
    and tstzrange(b.start_at, b.end_at, '[)') &&
      tstzrange(p_start_date::timestamp at time zone 'Asia/Manila',
                p_end_date::timestamp at time zone 'Asia/Manila', '[)');
  return result;
end;
$$;

notify pgrst, 'reload schema';
commit;
