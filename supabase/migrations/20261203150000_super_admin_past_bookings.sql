begin;

create function public.enforce_booking_start_role()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.start_at <= now() and not exists (
    select 1 from public.profiles where id = auth.uid() and lower(role) = 'super_admin'
  ) then
    raise exception using errcode = '42501', message = 'Only Super Admins can record past bookings.';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_booking_start_role() from public, anon, authenticated;

create trigger enforce_booking_start_role
before insert on public.function_room_bookings
for each row execute function public.enforce_booking_start_role();

create trigger enforce_booking_start_role
before insert on public.outdoor_event_bookings
for each row execute function public.enforce_booking_start_role();

create or replace function public.create_outdoor_event_booking(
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

  if p_end_at <= p_start_at then
    raise exception using errcode = '22023', message = 'The end time must be after the start time.';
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

commit;
