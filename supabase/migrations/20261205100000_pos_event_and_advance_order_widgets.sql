begin;

create function public.read_pos_booking_calendar_widget_v2(p_token_hash text, p_kind text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  payload jsonb;
  booking_store text;
  rows jsonb := '[]'::jsonb;
  upper_bound timestamptz := ((date_trunc('month', now() at time zone 'Asia/Manila') + interval '4 months 14 days') at time zone 'Asia/Manila');
begin
  if p_kind not in ('function_room', 'outdoor_event', 'advance_order') then
    raise exception using errcode = '22023', message = 'Choose a supported calendar widget.';
  end if;

  payload := public.read_pos_booking_widget(p_token_hash);
  if payload is null then return null; end if;

  select id::text into booking_store from public.stores
  where coalesce(store_name, name, '') ilike '%Pasong Tamo%' order by id limit 1;

  if payload->>'store_id' = booking_store and p_kind = 'function_room' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'source_type', 'function_room', 'customer_name', b.customer_name,
      'event_type', b.event_type, 'business_date', b.business_date,
      'status', b.status, 'start_at', b.start_at, 'end_at', b.end_at,
      'payment_status', b.payment_status, 'package_id', b.package_id,
      'package_name', coalesce(p.name, 'Package ' || b.package_id), 'guest_count', b.guest_count
    ) order by b.start_at, b.id), '[]'::jsonb) into rows
    from public.function_room_bookings b
    left join public.function_room_packages p on p.id = b.package_id
    where b.status in ('pending', 'confirmed') and b.end_at > now() and b.start_at < upper_bound
      and coalesce(b.payment_status, '') not in ('expired', 'cancelled', 'canceled')
      and not (b.status = 'pending' and b.payment_status = 'waiting_for_payment'
        and b.payment_proof_url is null and b.created_at <= now() - interval '24 hours')
      and not exists (select 1 from public.booking_pos_settlements s where s.booking_id = b.id);
  elsif payload->>'store_id' = booking_store and p_kind = 'outdoor_event' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'source_type', 'outdoor_event', 'customer_name', b.customer_name,
      'event_type', b.event_type, 'business_date', (b.start_at at time zone 'Asia/Manila')::date,
      'status', b.status, 'start_at', b.start_at, 'end_at', b.end_at,
      'payment_status', b.payment_status, 'guest_count', b.guest_count
    ) order by b.start_at, b.id), '[]'::jsonb) into rows
    from public.outdoor_event_bookings b
    where b.status in ('pending', 'confirmed') and b.end_at > now() and b.start_at < upper_bound;
  elsif p_kind = 'advance_order' then
    select coalesce(jsonb_agg(items.item_payload order by items.start_at, items.id), '[]'::jsonb) into rows
    from (
      select w.id, w.scheduled_for as start_at, jsonb_build_object(
        'id', w.id, 'source_type', 'advance_order', 'customer_name', w.customer_name,
        'event_type', coalesce(w.fulfillment_type, w.dining_option, 'Advance Order'),
        'business_date', (w.scheduled_for at time zone 'Asia/Manila')::date,
        'status', lower(coalesce(w.order_status, w.status::text)),
        'start_at', w.scheduled_for, 'end_at', w.scheduled_for + interval '1 hour',
        'payment_status', case when lower(coalesce(w.payment_status::text, '')) in ('paid', 'approved', 'completed') then 'paid' else 'pending' end,
        'reference_code', w.receipt_number
      ) as item_payload
      from public.web_orders w
      where w.store_id::text = payload->>'store_id' and w.scheduled_for + interval '1 hour' > now()
        and w.scheduled_for < upper_bound
        and lower(coalesce(w.order_status, w.status::text)) in ('pending', 'scheduled', 'accepted', 'preparing', 'ready')
      union all
      select q.id, q.scheduled_for as start_at, jsonb_build_object(
        'id', q.id, 'source_type', 'advance_order_quotation', 'customer_name', quote.customer,
        'event_type', quote.fulfillment,
        'business_date', (q.scheduled_for at time zone 'Asia/Manila')::date,
        'status', 'scheduled', 'start_at', q.scheduled_for,
        'end_at', q.scheduled_for + interval '1 hour',
        'payment_status', quote.payment_status, 'reference_code', 'Quotation'
      ) as item_payload
      from public.advance_order_calendar_entries q
      join public.advance_order_quotations quote on quote.id = q.quotation_id
      where q.store_id = payload->>'store_id' and q.status = 'scheduled'
        and q.scheduled_for + interval '1 hour' > now() and q.scheduled_for < upper_bound
    ) items;
  end if;

  return jsonb_set(payload, '{bookings}', rows);
end;
$$;

revoke all on function public.read_pos_booking_calendar_widget_v2(text, text) from public, anon, authenticated;
grant execute on function public.read_pos_booking_calendar_widget_v2(text, text) to service_role;
notify pgrst, 'reload schema';

commit;
