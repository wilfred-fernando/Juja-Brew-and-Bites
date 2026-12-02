begin;

create table public.messenger_booking_drafts (
  page_id text not null,
  psid text not null references public.messenger_contacts(psid) on delete cascade,
  version uuid not null default gen_random_uuid(),
  step text not null,
  details jsonb not null default '{}',
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  booking_id uuid references public.function_room_bookings(id) on delete set null,
  primary key (page_id, psid)
);

alter table public.messenger_booking_drafts enable row level security;
revoke all on public.messenger_booking_drafts from public, anon, authenticated;
grant select, insert, update, delete on public.messenger_booking_drafts to service_role;

select cron.schedule(
  'clear-expired-messenger-booking-drafts',
  '*/15 * * * *',
  $$delete from public.messenger_booking_drafts where expires_at <= now()$$
);

create function public.submit_messenger_booking(p_page_id text, p_psid text, p_version uuid)
returns uuid language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  draft public.messenger_booking_drafts;
  pkg public.function_room_packages;
  details jsonb;
  booking_date date;
  begins timestamptz;
  local_start timestamp;
  guests integer;
  result json;
  result_id uuid;
begin
  select * into draft from public.messenger_booking_drafts
    where page_id = p_page_id and psid = p_psid for update;
  if not found or draft.version <> p_version or draft.expires_at <= now() then
    raise exception using errcode = '22023', message = 'This booking request has expired or changed.';
  end if;
  if draft.booking_id is not null then return draft.booking_id; end if;
  if draft.step <> 'review' then
    raise exception using errcode = '22023', message = 'Review the booking details first.';
  end if;

  details := draft.details;
  booking_date := (details->>'date')::date;
  begins := (details->>'start')::timestamptz;
  local_start := begins at time zone 'Asia/Manila';
  guests := (details->>'guests')::integer;
  select * into pkg from public.function_room_packages
    where id = (details->>'package')::integer and is_active and id between 1 and 6 for share;
  if not found or guests is null or guests < 1
      or guests > pkg.capacity + (case when pkg.id = 6 then 0 else 3 end) then
    raise exception using errcode = '22023', message = 'The package or guest count needs to be reviewed.';
  end if;
  if booking_date is null or begins is null or begins < now() + interval '3 hours'
      or local_start < booking_date + interval '10 hours'
      or local_start > booking_date + interval '23 hours' then
    raise exception using errcode = '22023', message = 'This time is no longer available for booking.';
  end if;
  if coalesce(length(details->>'name'), 0) not between 2 and 120
      or coalesce(length(details->>'event'), 0) not between 2 and 80
      or coalesce(details->>'phone', '') !~ '^\+?[0-9]{7,15}$'
      or coalesce(details->>'email', '') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception using errcode = '22023', message = 'The booking contact details are incomplete.';
  end if;

  -- The shared booking RPC serializes slot checks and enforces the one-hour buffer.
  result := public.create_booking(json_build_object(
    'package_id', pkg.id, 'business_date', booking_date, 'start_at', begins,
    'end_at', begins + interval '3 hours', 'duration_hours', 3, 'extension_hours', 0,
    'guest_count', guests, 'customer_name', details->>'name', 'event_type', details->>'event',
    'contact_number', details->>'phone', 'email', details->>'email', 'deposit_amount', 1000,
    'status', 'pending', 'payment_status', 'waiting_for_payment'
  ));
  result_id := (result->>'id')::uuid;
  if result_id is null then raise exception 'Booking was not saved'; end if;
  update public.function_room_bookings
    set created_via = 'messenger', created_by_name = 'JujaBot'
    where id = result_id;
  update public.messenger_booking_drafts
    set booking_id = result_id, step = 'submitted', details = '{}'
    where page_id = p_page_id and psid = p_psid;
  return result_id;
end;
$$;

revoke all on function public.submit_messenger_booking(text,text,uuid) from public, anon, authenticated;
grant execute on function public.submit_messenger_booking(text,text,uuid) to service_role;
notify pgrst, 'reload schema';
commit;
