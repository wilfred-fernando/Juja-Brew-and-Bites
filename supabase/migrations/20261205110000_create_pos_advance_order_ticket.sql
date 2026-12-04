begin;

alter table public.advance_order_calendar_entries add column pos_ticket_id uuid;

create function public.create_pos_advance_order_ticket(p_entry_id uuid, p_store_id text)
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
    'variantDetails', (select string_agg(value, ', ' order by position)
      from jsonb_array_elements_text(case when jsonb_typeof(line->'options') = 'array' then line->'options' else '[]'::jsonb end)
      with ordinality options(value, position))
  ) order by line_index), sum((line->>'unit')::numeric * (line->>'quantity')::numeric) / 100
  into items, total
  from jsonb_array_elements(quote.lines) with ordinality quoted(line, line_index)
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

revoke all on function public.create_pos_advance_order_ticket(uuid, text) from public, anon;
grant execute on function public.create_pos_advance_order_ticket(uuid, text) to authenticated;
notify pgrst, 'reload schema';
commit;
