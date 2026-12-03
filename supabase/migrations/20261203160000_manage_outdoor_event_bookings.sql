begin;

alter table public.outdoor_event_bookings
  add column revision bigint not null default 0,
  add column deleted_at timestamptz,
  add column deleted_by uuid;

create function public.bump_outdoor_event_revision()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.revision := old.revision + 1;
  return new;
end;
$$;

revoke all on function public.bump_outdoor_event_revision() from public, anon, authenticated;

create trigger bump_outdoor_event_revision
before update on public.outdoor_event_bookings
for each row execute function public.bump_outdoor_event_revision();

create or replace function public.enforce_outdoor_event_hours()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  local_start timestamp := new.start_at at time zone 'Asia/Manila';
  local_end timestamp := new.end_at at time zone 'Asia/Manila';
begin
  if tg_op = 'UPDATE' and new.start_at is not distinct from old.start_at
    and new.end_at is not distinct from old.end_at then
    return new;
  end if;
  if local_start::date <> local_end::date
    or local_start <> date_trunc('hour', local_start)
    or local_end <> date_trunc('hour', local_end)
    or local_end <= local_start then
    raise exception using errcode = '22023',
      message = 'Outdoor events must start and end on the hour on the same Manila date, with a later end time.';
  end if;
  return new;
end;
$$;

create function public.save_outdoor_event_booking_details(p_booking jsonb, p_id uuid, p_revision bigint)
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
  booking_id uuid := p_id;
  requested_start timestamptz := (p_booking->>'start_at')::timestamptz;
  requested_end timestamptz := (p_booking->>'end_at')::timestamptz;
  current_booking public.outdoor_event_bookings%rowtype;
begin
  select lower(role) into requester_role from public.profiles where id = auth.uid();
  if requester_role is null or requester_role not in ('cashier', 'admin', 'super_admin') then
    raise exception using errcode = '42501', message = 'Booking access is required.';
  end if;

  if p_id is not null then
    if requester_role not in ('admin', 'super_admin') then
      raise exception using errcode = '42501', message = 'Admin access is required.';
    end if;
    select * into current_booking from public.outdoor_event_bookings
    where id = p_id and revision = p_revision and status in ('pending', 'confirmed')
    for update;
    if not found then
      raise exception using errcode = '40001', message = 'The booking changed. Refresh the list and try again.';
    end if;
    if requester_role <> 'super_admin' and requested_start <= now()
      and requested_start is distinct from current_booking.start_at then
      raise exception using errcode = '42501', message = 'Only Super Admins can move bookings to a past date or time.';
    end if;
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

  if booking_id is null then
    booking_id := public.create_outdoor_event_booking(
      p_booking->>'customer_name', p_booking->>'event_type', p_booking->>'contact_number',
      (p_booking->>'guest_count')::integer, requested_start, requested_end
    );
  end if;

  update public.outdoor_event_bookings
  set customer_name = btrim(p_booking->>'customer_name'),
      event_type = btrim(p_booking->>'event_type'),
      contact_number = btrim(p_booking->>'contact_number'),
      guest_count = (p_booking->>'guest_count')::integer,
      start_at = requested_start, end_at = requested_end,
      user_id = customer_id, email = booking_email, deposit_amount = booking_deposit,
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
exception when exclusion_violation then
  raise exception using errcode = '23P01', message = 'This time overlaps another outdoor event booking.';
end;
$$;

revoke all on function public.save_outdoor_event_booking_details(jsonb, uuid, bigint) from public, anon, authenticated;

create or replace function public.create_outdoor_event_booking_details(p_booking jsonb)
returns uuid language sql security definer set search_path = ''
as $$ select public.save_outdoor_event_booking_details(p_booking, null, null); $$;

create function public.edit_outdoor_event_booking(p_id uuid, p_revision bigint, p_booking jsonb)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if p_id is null or p_revision is null then
    raise exception using errcode = '22023', message = 'A booking ID and revision are required.';
  end if;
  perform public.save_outdoor_event_booking_details(p_booking, p_id, p_revision);
end;
$$;

create function public.delete_outdoor_event_booking(p_id uuid, p_revision bigint)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles where id = auth.uid() and lower(role) in ('admin', 'super_admin')
  ) then
    raise exception using errcode = '42501', message = 'Admin access is required.';
  end if;

  update public.outdoor_event_bookings
  set status = 'cancelled', deleted_at = now(), deleted_by = auth.uid()
  where id = p_id and revision = p_revision and status in ('pending', 'confirmed');
  if not found then
    raise exception using errcode = '40001', message = 'The booking changed. Refresh the list and try again.';
  end if;
end;
$$;

revoke all on function public.edit_outdoor_event_booking(uuid, bigint, jsonb) from public, anon;
revoke all on function public.delete_outdoor_event_booking(uuid, bigint) from public, anon;
grant execute on function public.edit_outdoor_event_booking(uuid, bigint, jsonb) to authenticated;
grant execute on function public.delete_outdoor_event_booking(uuid, bigint) to authenticated;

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
    'user_id', case when requester_role in ('admin', 'super_admin') then b.user_id end,
    'revision', case when requester_role in ('admin', 'super_admin') then b.revision end,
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
