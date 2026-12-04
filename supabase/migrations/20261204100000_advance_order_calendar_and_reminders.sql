begin;

create table public.advance_order_calendar_entries (
  id uuid primary key default gen_random_uuid(),
  quotation_id uuid not null unique references public.advance_order_quotations(id) on delete cascade,
  store_id text not null,
  branch_name text not null,
  customer text not null,
  fulfillment text not null,
  scheduled_for timestamptz not null,
  lines jsonb not null default '[]'::jsonb check (jsonb_typeof(lines) = 'array'),
  notes text not null default '',
  status text not null default 'scheduled' check (status in ('scheduled', 'cancelled')),
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index advance_order_calendar_entries_schedule_idx
  on public.advance_order_calendar_entries(store_id, scheduled_for)
  where status = 'scheduled';

create function public.add_advance_order_quotation_to_calendar(p_quotation_id uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  requester_role text;
  quotation public.advance_order_quotations%rowtype;
  entry_id uuid;
begin
  select lower(replace(role, '-', '_')) into requester_role
  from public.profiles where id = auth.uid();
  if requester_role not in ('admin', 'super_admin') then
    raise exception using errcode = '42501', message = 'Admin access is required.';
  end if;

  select * into quotation from public.advance_order_quotations where id = p_quotation_id;
  if not found then
    raise exception using errcode = '22023', message = 'Saved quotation was not found.';
  end if;
  if quotation.store_id is null or quotation.order_date is null or quotation.order_time is null then
    raise exception using errcode = '22023', message = 'Choose a branch, order date, and order time before adding this quotation to the calendar.';
  end if;
  if (quotation.order_date + quotation.order_time) at time zone 'Asia/Manila' <= now() then
    raise exception using errcode = '22023', message = 'Choose a future advance order time.';
  end if;

  insert into public.advance_order_calendar_entries (
    quotation_id, store_id, branch_name, customer, fulfillment, scheduled_for, lines, notes, status
  ) values (
    quotation.id, quotation.store_id, coalesce(quotation.branch_name, ''), quotation.customer,
    quotation.fulfillment, (quotation.order_date + quotation.order_time) at time zone 'Asia/Manila',
    quotation.lines, quotation.notes, 'scheduled'
  )
  on conflict (quotation_id) do update set
    store_id = excluded.store_id,
    branch_name = excluded.branch_name,
    customer = excluded.customer,
    fulfillment = excluded.fulfillment,
    scheduled_for = excluded.scheduled_for,
    lines = excluded.lines,
    notes = excluded.notes,
    status = 'scheduled',
    updated_at = now()
  returning id into entry_id;

  return entry_id;
end;
$$;

create function public.list_pos_advance_order_calendar(p_store_id text, p_start_date date, p_end_date date)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  requester_role text;
  requester_store text;
  result jsonb;
begin
  select lower(replace(role, '-', '_')), store_id::text into requester_role, requester_store
  from public.profiles where id = auth.uid();

  if requester_role is null then
    raise exception using errcode = '42501', message = 'Staff login is required.';
  end if;

  if requester_role in ('kds', 'kitchen') then
    if requester_store is null or p_store_id is distinct from requester_store then
      raise exception using errcode = '42501', message = 'Wrong KDS branch.';
    end if;
  elsif requester_role in ('cashier', 'admin', 'super_admin') then
    perform public.booking_pos_actor(p_store_id);
  else
    raise exception using errcode = '42501', message = 'Calendar access is required.';
  end if;

  if p_start_date is null or p_end_date is null or not isfinite(p_start_date)
    or not isfinite(p_end_date) or p_end_date - p_start_date not between 1 and 42 then
    raise exception using errcode = '22023', message = 'Calendar date range must be between 1 and 42 days.';
  end if;

  select coalesce(jsonb_agg(rows.entry order by rows.scheduled_for, rows.id), '[]'::jsonb)
  into result
  from (
    select w.id, w.scheduled_for, jsonb_build_object(
      'id', w.id, 'source_type', 'advance_order', 'customer_name', w.customer_name,
      'event_type', coalesce(w.fulfillment_type, w.dining_option, 'Advance Order'),
      'business_date', (w.scheduled_for at time zone 'Asia/Manila')::date,
      'start_at', w.scheduled_for, 'status', lower(coalesce(w.order_status, w.status::text)),
      'reference_code', w.receipt_number, 'branch_name', s.name,
      'total', w.total, 'items', w.items, 'guest_count', null, 'notes', w.notes
    ) entry
    from public.web_orders w
    left join public.stores s on s.id::text = w.store_id::text
    where w.store_id::text = p_store_id
      and w.scheduled_for >= p_start_date::timestamp at time zone 'Asia/Manila'
      and w.scheduled_for < p_end_date::timestamp at time zone 'Asia/Manila'
      and lower(coalesce(w.order_status, w.status::text)) in ('pending', 'scheduled', 'accepted', 'preparing', 'ready')
      and w.scheduled_for is not null
    union all
    select q.id, q.scheduled_for, jsonb_build_object(
      'id', q.id, 'source_type', 'quotation', 'customer_name', q.customer,
      'event_type', q.fulfillment,
      'business_date', (q.scheduled_for at time zone 'Asia/Manila')::date,
      'start_at', q.scheduled_for, 'status', q.status,
      'reference_code', 'Quotation', 'branch_name', q.branch_name,
      'total', (select coalesce(sum((line->>'unit')::numeric * (line->>'quantity')::numeric), 0) from jsonb_array_elements(q.lines) line),
      'items', q.lines, 'guest_count', null, 'notes', q.notes
    ) entry
    from public.advance_order_calendar_entries q
    where q.store_id = p_store_id and q.status = 'scheduled'
      and q.scheduled_for >= p_start_date::timestamp at time zone 'Asia/Manila'
      and q.scheduled_for < p_end_date::timestamp at time zone 'Asia/Manila'
  ) rows;

  return result;
end;
$$;

create or replace function public.list_pos_booking_reminders(p_store_id text)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  actor_role text;
  actor_store text;
  booking_store text;
  result jsonb;
begin
  select lower(replace(p.role, '-', '_')), p.store_id::text into actor_role, actor_store
  from public.profiles p where p.id = auth.uid();

  if actor_role in ('kds', 'kitchen') then
    if actor_store is null or p_store_id is distinct from actor_store then
      raise exception using errcode = '42501', message = 'Wrong KDS branch.';
    end if;
  elsif actor_role in ('cashier', 'admin', 'super_admin') then
    if p_store_id is not null then
      perform public.booking_pos_actor(p_store_id);
    elsif actor_role <> 'super_admin' then
      raise exception using errcode = '42501', message = 'Wrong POS branch.';
    end if;
  else
    raise exception using errcode = '42501', message = 'Staff login required.';
  end if;

  select id::text into booking_store from public.stores
    where coalesce(store_name, name, '') ilike '%Pasong Tamo%' order by id limit 1;

  select coalesce(jsonb_agg(items.entry order by items.start_at, items.id), '[]'::jsonb)
  into result
  from (
    select b.id, b.start_at, jsonb_build_object(
      'id', b.id, 'source_type', 'function_room', 'reference_code', b.reference_code,
      'customer_name', b.customer_name, 'status', b.status, 'payment_status', b.payment_status,
      'start_at', b.start_at, 'end_at', b.end_at, 'package_id', b.package_id,
      'guest_count', b.guest_count, 'event_type', b.event_type
    ) entry
    from public.function_room_bookings b
    where b.status = 'confirmed' and coalesce(b.payment_status, '') not in ('expired', 'cancelled')
      and b.start_at > statement_timestamp() and b.start_at <= statement_timestamp() + interval '4 hours'
      and (p_store_id is null or p_store_id = booking_store)
      and not exists(select 1 from public.booking_pos_settlements s where s.booking_id = b.id)
    union all
    select o.id, o.start_at, jsonb_build_object(
      'id', o.id, 'source_type', 'outdoor_event', 'customer_name', o.customer_name,
      'status', o.status, 'start_at', o.start_at, 'end_at', o.end_at,
      'guest_count', o.guest_count, 'event_type', o.event_type
    )
    from public.outdoor_event_bookings o
    where o.status = 'confirmed'
      and o.start_at > statement_timestamp() and o.start_at <= statement_timestamp() + interval '4 hours'
      and (p_store_id is null or p_store_id = booking_store)
    union all
    select w.id, w.scheduled_for, jsonb_build_object(
      'id', w.id, 'source_type', 'advance_order', 'reference_code', w.receipt_number,
      'customer_name', w.customer_name, 'status', lower(coalesce(w.order_status, w.status::text)),
      'start_at', w.scheduled_for, 'end_at', w.scheduled_for,
      'guest_count', null, 'event_type', coalesce(w.fulfillment_type, w.dining_option, 'Advance Order')
    )
    from public.web_orders w
    where w.scheduled_for > statement_timestamp() and w.scheduled_for <= statement_timestamp() + interval '4 hours'
      and lower(coalesce(w.order_status, w.status::text)) in ('pending', 'scheduled', 'accepted', 'preparing')
      and (p_store_id is null or w.store_id::text = p_store_id)
    union all
    select q.id, q.scheduled_for, jsonb_build_object(
      'id', q.id, 'source_type', 'advance_order_quotation', 'reference_code', 'Quotation',
      'customer_name', q.customer, 'status', 'scheduled', 'start_at', q.scheduled_for,
      'end_at', q.scheduled_for, 'guest_count', null, 'event_type', q.fulfillment
    )
    from public.advance_order_calendar_entries q
    where q.status = 'scheduled' and q.scheduled_for > statement_timestamp()
      and q.scheduled_for <= statement_timestamp() + interval '4 hours'
      and (p_store_id is null or q.store_id = p_store_id)
  ) items;
  return result;
end $$;

revoke all on public.advance_order_calendar_entries from public, anon, authenticated;
grant select, insert, update on public.advance_order_calendar_entries to authenticated;
alter table public.advance_order_calendar_entries enable row level security;

revoke all on function public.add_advance_order_quotation_to_calendar(uuid) from public, anon;
revoke all on function public.list_pos_advance_order_calendar(text,date,date) from public, anon;
revoke all on function public.list_pos_booking_reminders(text) from public, anon;
grant execute on function public.add_advance_order_quotation_to_calendar(uuid) to authenticated;
grant execute on function public.list_pos_advance_order_calendar(text,date,date) to authenticated;
grant execute on function public.list_pos_booking_reminders(text) to authenticated;

notify pgrst, 'reload schema';
commit;
