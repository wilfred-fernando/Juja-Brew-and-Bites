begin;

alter table public.advance_order_quotations
  add column discount_bps integer check (discount_bps between 0 and 10000);

-- Distribute the order discount over the post-item-discount balances.
-- Rounding cumulative shares keeps the total exact to the cent.
create function public.price_advance_quotation_lines(p_lines jsonb, p_discount_cents bigint, p_discount_bps integer)
returns table(line jsonb, line_index bigint, gross_cents numeric, discount_cents numeric)
language sql immutable set search_path = ''
as $$
  with gross as (
    select item, position, (item->>'unit')::numeric * (item->>'quantity')::numeric as amount
    from jsonb_array_elements(p_lines) with ordinality as entries(item, position)
  ), balances as (
    select *, least(amount, case
      when item->>'discount_bps' ~ '^[0-9]{1,5}$'
        then round(amount * least(10000, (item->>'discount_bps')::numeric) / 10000)
      when item->>'discount_cents' ~ '^[0-9]{1,16}$' then (item->>'discount_cents')::numeric
      else 0 end) as item_discount
    from gross
  ), shares as (
    select *, amount - item_discount as balance,
      sum(amount - item_discount) over (order by position) as cumulative,
      sum(amount - item_discount) over () as total_balance
    from balances
  ), priced as (
    select *, case when p_discount_bps is null then least(p_discount_cents, total_balance)
      else round(total_balance * p_discount_bps / 10000) end as order_discount
    from shares
  )
  select item, position, amount, item_discount + coalesce(
    round(order_discount * cumulative / nullif(total_balance, 0))
    - round(order_discount * (cumulative - balance) / nullif(total_balance, 0)), 0)
  from priced;
$$;

revoke all on function public.price_advance_quotation_lines(jsonb,bigint,integer) from public, anon, authenticated;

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
      'total', (select coalesce(sum(gross_cents - discount_cents), 0) / 100 from public.price_advance_quotation_lines(quote.lines, quote.discount_cents, quote.discount_bps)),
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

create or replace function public.create_pos_advance_order_ticket(p_entry_id uuid, p_store_id text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  entry public.advance_order_calendar_entries%rowtype;
  quote public.advance_order_quotations%rowtype;
  ticket public.open_tickets%rowtype;
  items jsonb;
  total numeric;
  dining text;
begin
  perform public.booking_pos_actor(p_store_id);
  select * into entry from public.advance_order_calendar_entries
    where id = p_entry_id and store_id = p_store_id and status = 'scheduled' for update;
  if not found then
    raise exception using errcode = '22023', message = 'This scheduled quotation is unavailable at the current branch.';
  end if;

  if entry.pos_ticket_id is not null then
    select * into ticket from public.open_tickets
      where id = entry.pos_ticket_id and store_id::text = p_store_id and is_closed is not true;
    if not found then
      raise exception using errcode = '22023', message = 'A ticket was already created and closed for this quotation.';
    end if;
    return jsonb_build_object('ticket', to_jsonb(ticket), 'created', false);
  end if;

  select * into quote from public.advance_order_quotations where id = entry.quotation_id for share;
  if not found or quote.store_id is distinct from p_store_id then
    raise exception using errcode = '22023', message = 'The quotation branch changed. Update its calendar entry first.';
  end if;
  if jsonb_array_length(quote.lines) = 0 or exists (
    select 1 from jsonb_array_elements(quote.lines) line
    where nullif(btrim(line->>'name'), '') is null
       or coalesce(line->>'unit', '') !~ '^[0-9]{1,12}$'
       or coalesce(line->>'quantity', '') !~ '^[1-9][0-9]{0,3}$'
  ) then
    raise exception using errcode = '22023', message = 'Add valid items to the quotation before creating a ticket.';
  end if;

  select jsonb_agg(jsonb_build_object(
    'id', menu_item.id, 'name', line->>'name',
    'category', menu_item.category, 'cartItemId', gen_random_uuid(),
    'quantity', (line->>'quantity')::integer, 'unitPrice', (line->>'unit')::numeric / 100,
    'discountAmount', quoted.discount_cents / 100,
    'variantDetails', (select string_agg(value, ', ' order by position)
      from jsonb_array_elements_text(case when jsonb_typeof(line->'options') = 'array' then line->'options' else '[]'::jsonb end)
      with ordinality options(value, position))
  ) order by line_index), sum(quoted.gross_cents - quoted.discount_cents) / 100
  into items, total
  from public.price_advance_quotation_lines(quote.lines, quote.discount_cents, quote.discount_bps) quoted
  left join lateral (
    select m.id, m.category
    from public.menu_items m
    where line->>'custom' is distinct from 'true'
      and (m.id::text = line->>'menuItemId' or (line->>'menuItemId' is null and m.name = line->>'name'))
      and (line->>'menuItemId' is not null or (select count(*) from public.menu_items where name = line->>'name') = 1)
  ) menu_item on true;

  select name into dining from public.pos_dining_options
    where store_id::text = p_store_id and is_active is true
      and lower(name) = case when quote.fulfillment = 'Pickup' then 'takeout' else lower(quote.fulfillment) end
    order by sort_order, id limit 1;

  insert into public.open_tickets (store_id, ticket_name, order_type, items, total_amount)
    values (p_store_id::uuid, 'Advance · ' || quote.customer, dining, items, total)
    returning * into ticket;
  insert into public.open_ticket_items (ticket_id, line_index, item_data)
    select ticket.id, (position - 1)::integer, item
    from jsonb_array_elements(items) with ordinality lines(item, position);
  update public.advance_order_calendar_entries set pos_ticket_id = ticket.id where id = entry.id;

  return jsonb_build_object('ticket', to_jsonb(ticket), 'created', true,
    'customer', quote.customer, 'notes', quote.notes, 'payment_status', quote.payment_status);
end;
$$;

drop function public.price_advance_quotation_lines(jsonb,bigint);

notify pgrst, 'reload schema';
commit;
