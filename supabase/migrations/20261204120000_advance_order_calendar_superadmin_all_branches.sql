begin;

alter table public.advance_order_quotations
  add column if not exists payment_status text not null default 'pending'
  check (payment_status in ('pending', 'paid'));

create or replace function public.list_pos_advance_order_calendar(p_store_id text, p_start_date date, p_end_date date)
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
  elsif requester_role = 'cashier' then
    perform public.booking_pos_actor(p_store_id);
  elsif requester_role = 'admin' then
    if p_store_id is null then
      raise exception using errcode = '42501', message = 'Select a POS branch.';
    end if;
    perform public.booking_pos_actor(p_store_id);
  elsif requester_role = 'super_admin' then
    if p_store_id is not null then
      perform public.booking_pos_actor(p_store_id);
    end if;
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
      'payment_status', case when lower(coalesce(w.payment_status::text, '')) in ('paid', 'approved', 'completed') then 'paid' else 'pending' end,
      'total', w.total, 'items', w.items, 'guest_count', null, 'notes', w.notes
    ) entry
    from public.web_orders w
    left join public.stores s on s.id::text = w.store_id::text
    where (p_store_id is null or w.store_id::text = p_store_id)
      and w.scheduled_for >= p_start_date::timestamp at time zone 'Asia/Manila'
      and w.scheduled_for < p_end_date::timestamp at time zone 'Asia/Manila'
      and lower(coalesce(w.order_status, w.status::text)) in ('pending', 'scheduled', 'accepted', 'preparing', 'ready')
      and w.scheduled_for is not null
    union all
    select q.id, q.scheduled_for, jsonb_build_object(
      'id', q.id, 'source_type', 'quotation', 'customer_name', quote.customer,
      'event_type', quote.fulfillment,
      'business_date', (q.scheduled_for at time zone 'Asia/Manila')::date,
      'start_at', q.scheduled_for, 'status', q.status,
      'payment_status', quote.payment_status,
      'reference_code', 'Quotation', 'branch_name', quote.branch_name,
      'total', (select coalesce(sum((line->>'unit')::numeric * (line->>'quantity')::numeric), 0) / 100 from jsonb_array_elements(quote.lines) line),
      'items', quote.lines, 'guest_count', null, 'notes', quote.notes
    ) entry
    from public.advance_order_calendar_entries q
    join public.advance_order_quotations quote on quote.id = q.quotation_id
    where (p_store_id is null or q.store_id = p_store_id) and q.status = 'scheduled'
      and q.scheduled_for >= p_start_date::timestamp at time zone 'Asia/Manila'
      and q.scheduled_for < p_end_date::timestamp at time zone 'Asia/Manila'
  ) rows;

  return result;
end;
$$;

revoke all on function public.list_pos_advance_order_calendar(text,date,date) from public, anon;
grant execute on function public.list_pos_advance_order_calendar(text,date,date) to authenticated;
notify pgrst, 'reload schema';

commit;
