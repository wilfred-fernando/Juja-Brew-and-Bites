begin;

create table public.outdoor_event_bookings (
  id uuid primary key default gen_random_uuid(),
  customer_name text not null check (length(btrim(customer_name)) between 1 and 150),
  event_type text not null check (length(btrim(event_type)) between 1 and 150),
  contact_number text not null check (length(btrim(contact_number)) between 1 and 50),
  guest_count integer not null check (guest_count > 0),
  start_at timestamptz not null,
  end_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'cancelled')),
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  check (isfinite(start_at) and isfinite(end_at) and start_at < end_at),
  exclude using gist (tstzrange(start_at, end_at, '[)') with &&)
    where (status in ('pending', 'confirmed'))
);

alter table public.outdoor_event_bookings enable row level security;
revoke all on public.outdoor_event_bookings from public, anon, authenticated;

create function public.create_outdoor_event_booking(
  p_customer_name text, p_event_type text, p_contact_number text,
  p_guest_count integer, p_start_at timestamptz, p_end_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id uuid;
begin
  if not exists (
    select 1 from public.profiles where id = auth.uid()
      and lower(role) in ('cashier', 'admin', 'super_admin')
  ) then
    raise exception using errcode = '42501', message = 'Booking access is required.';
  end if;

  if p_start_at <= now() or p_end_at <= p_start_at then
    raise exception using errcode = '22023', message = 'Choose a future start and a later end time.';
  end if;

  insert into public.outdoor_event_bookings (
    customer_name, event_type, contact_number, guest_count, start_at, end_at
  ) values (
    btrim(p_customer_name), btrim(p_event_type), btrim(p_contact_number),
    p_guest_count, p_start_at, p_end_at
  ) returning id into new_id;
  return new_id;
exception when exclusion_violation then
  raise exception using errcode = '23P01', message = 'This time overlaps another outdoor event booking.';
end;
$$;

create function public.list_outdoor_event_calendar(p_start_date date, p_end_date date)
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

create function public.update_outdoor_event_status(p_id uuid, p_status text, p_expected_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles where id = auth.uid()
      and lower(role) in ('admin', 'super_admin')
  ) then
    raise exception using errcode = '42501', message = 'Admin access is required.';
  end if;

  update public.outdoor_event_bookings set status = p_status
  where id = p_id and status = p_expected_status
    and ((status = 'pending' and p_status = 'confirmed')
      or (status in ('pending', 'confirmed') and p_status = 'cancelled'));
  if not found then
    raise exception using errcode = '22023', message = 'The booking changed. Refresh the calendar and try again.';
  end if;
end;
$$;

revoke all on function public.create_outdoor_event_booking(text, text, text, integer, timestamptz, timestamptz) from public, anon;
revoke all on function public.list_outdoor_event_calendar(date, date) from public, anon;
revoke all on function public.update_outdoor_event_status(uuid, text, text) from public, anon;
grant execute on function public.create_outdoor_event_booking(text, text, text, integer, timestamptz, timestamptz) to authenticated;
grant execute on function public.list_outdoor_event_calendar(date, date) to authenticated;
grant execute on function public.update_outdoor_event_status(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
commit;
