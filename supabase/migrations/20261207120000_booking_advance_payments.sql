begin;

create table public.booking_advance_payments (
  request_id uuid primary key,
  booking_id uuid not null references public.function_room_bookings(id),
  order_id uuid not null unique references public.orders(id),
  amount numeric(12,2) not null check (amount > 0),
  payment_method text not null check (payment_method in ('Cash','Card','QRPH')),
  recorded_by uuid not null references auth.users(id)
);
create index booking_advance_payments_booking_idx on public.booking_advance_payments(booking_id);
alter table public.booking_advance_payments enable row level security;
revoke all on public.booking_advance_payments from public, anon, authenticated;

create function public.record_booking_advance_payment(p_booking_id uuid, p_request_id uuid,
  p_amount numeric, p_method text, p_actor uuid) returns text
language plpgsql security definer set search_path=public as $$
declare
  booking public.function_room_bookings;
  existing public.booking_advance_payments;
  shift public.cashier_pos;
  branch text;
  receipt record;
  order_id uuid := gen_random_uuid();
  line jsonb;
begin
  if not exists(select 1 from public.profiles where id=p_actor and lower(role) in ('admin','super_admin')) then
    raise exception 'Admin access required';
  end if;
  if p_request_id is null or p_amount is null or not (p_amount between 0.01 and 9999999999.99)
    or p_amount <> round(p_amount,2) or p_method is null or p_method not in ('Cash','Card','QRPH') then
    raise exception 'Enter a positive amount and select Cash, Card or QRPH';
  end if;
  select * into booking from public.function_room_bookings where id=p_booking_id for update;
  select * into existing from public.booking_advance_payments where request_id=p_request_id;
  if found then
    if existing.booking_id<>p_booking_id or existing.amount<>p_amount or existing.payment_method<>p_method then
      raise exception 'This payment reference has already been used';
    end if;
    return (select receipt_number from public.orders where id=existing.order_id);
  end if;
  if booking.id is null or booking.status<>'confirmed' or booking.end_at<=now()
    or exists(select 1 from public.booking_pos_settlements where booking_id=p_booking_id)
    or exists(select 1 from public.booking_gc_batches where booking_id=p_booking_id) then
    raise exception 'Select a confirmed, unsettled booking';
  end if;
  select store_id into branch from public.booking_reservation_vouchers where booking_id=p_booking_id;
  if branch is null then
    select id::text into branch from public.stores where coalesce(store_name,name,'') ilike '%Pasong Tamo%' order by id limit 1;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('reservation_shift:'||branch,0));
  select s.* into shift from public.cashier_pos s where s.store_id::text=branch and s.mode='open' and s.cashier_id is not null
    and not exists(select 1 from public.cashier_pos later where later.store_id=s.store_id and later.created_at>s.created_at
      and (later.mode='end_day' or (later.cashier_id=s.cashier_id and later.mode in ('open','close'))))
    order by s.created_at desc limit 1 for update;
  if shift.id is null then raise exception 'Open an online shift in the booking branch before recording this payment'; end if;
  select * into receipt from public.generate_receipt_number(branch::uuid);
  line := jsonb_build_object('name','Function Room Advance Payment','quantity',1,'unitPrice',p_amount,
    'price',p_amount,'category','Reservations','instructions','Booking '||booking.customer_name);
  insert into public.orders(id,order_number,receipt_number,receipt_sequence,receipt_date,store_id,branch_id,customer_name,
    items,subtotal,total,discount,gross_amount,discount_amount,net_amount,order_type,dining_option,cashier_id,paid_at,created_at,
    status,payment_method,inventory_deducted,source_metadata)
  values(order_id,receipt.receipt_number,receipt.receipt_number,receipt.receipt_sequence,receipt.receipt_date,branch,branch,booking.customer_name,
    jsonb_build_array(line),p_amount,p_amount::text,'0',p_amount,0,p_amount,'Advance Payment','Advance Payment',shift.cashier_id,now(),now(),
    'paid',p_method,true,jsonb_build_object('transaction_kind','booking_advance_payment','advance_payment_booking_id',booking.id,
      'shift_id',shift.id,'payment_splits',jsonb_build_array(jsonb_build_object('method',p_method,'amount',p_amount)),
      'payment_label',p_method,'exclude_loyalty',true));
  insert into public.order_items(order_id,name,category_name,quantity,unit_price,line_total,gross_amount,discount_amount,net_amount)
    values(order_id,'Function Room Advance Payment','Reservations',1,p_amount,p_amount,p_amount,0,p_amount);
  insert into public.booking_advance_payments values(p_request_id,booking.id,order_id,p_amount,p_method,p_actor);
  return receipt.receipt_number;
end $$;
revoke all on function public.record_booking_advance_payment(uuid,uuid,numeric,text,uuid) from public,anon,authenticated;
grant execute on function public.record_booking_advance_payment(uuid,uuid,numeric,text,uuid) to service_role;

create function public.booking_advance_credit(p_booking_id uuid) returns numeric
language sql stable security definer set search_path=public as $$
  select coalesce(sum(p.amount),0) from public.booking_advance_payments p join public.orders o on o.id=p.order_id
  where p.booking_id=p_booking_id and o.status='paid' and coalesce(o.refund_amount,0)=0;
$$;
revoke all on function public.booking_advance_credit(uuid) from public,anon,authenticated;

-- POS exposes the combined credit in its existing voucher payload.
do $$
declare signature text; definition text;
begin
  foreach signature in array array['public.list_pos_confirmed_bookings(text)','public.get_pos_saved_ticket_booking(text,uuid)'] loop
    select pg_get_functiondef(signature::regprocedure) into definition;
    if strpos(definition,'''amount'',v.amount')=0 or strpos(definition,'when v.booking_id is null then null')=0 then
      raise exception 'Review POS booking credit projection: %',signature;
    end if;
    definition:=replace(definition,'when v.booking_id is null then null','when v.booking_id is null and public.booking_advance_credit(b.id)=0 then null');
    definition:=replace(definition,'''amount'',v.amount','''amount'',coalesce(v.amount,0)+public.booking_advance_credit(b.id)');
    execute definition;
  end loop;
end $$;

-- Validate the full prepaid amount, then remove receipted payments from the
-- sale totals. An older unreceipted reservation keeps its previous treatment.
do $$
declare definition text; recognition_start integer; settlement_start integer;
begin
  select pg_get_functiondef('public.complete_pos_booking_sale(uuid,uuid,jsonb,jsonb,uuid[])'::regprocedure) into definition;
  if strpos(definition,'if voucher.collection_order_id is not null and credit>0 then')=0
    or strpos(definition,'if exists(select 1 from public.booking_gc_batches where booking_id=p_booking_id)')=0 then
    raise exception 'Review the POS settlement function before adding advance payments';
  end if;
  definition:=replace(definition,'if exists(select 1 from public.booking_gc_batches where booking_id=p_booking_id)',
    'credit:=credit+public.booking_advance_credit(p_booking_id); if exists(select 1 from public.booking_gc_batches where booking_id=p_booking_id)');
  recognition_start:=strpos(definition,'if voucher.collection_order_id is not null and credit>0 then');
  settlement_start:=strpos(definition,'insert into public.booking_pos_settlements(');
  if settlement_start<=recognition_start then raise exception 'Review POS advance recognition block'; end if;
  definition:=overlay(definition placing regexp_replace(substr(definition,recognition_start,settlement_start-recognition_start),
    '\mcredit\M','recognized_credit','g') from recognition_start for settlement_start-recognition_start);
  definition:=regexp_replace(definition,'\mdeclare\M','declare recognized_credit numeric;', 'i');
  definition:=replace(definition,'if voucher.collection_order_id is not null and recognized_credit>0 then',
    'recognized_credit:=case when voucher.collection_order_id is not null then credit else public.booking_advance_credit(p_booking_id) end; if recognized_credit>0 then');
  definition:=replace(definition,$old$select jsonb_agg(p) from jsonb_array_elements(draft.source_metadata->'payment_splits') p
        where p->>'method'<>'Reservation Fee Applied'$old$,
    $new$select jsonb_agg(case when p->>'method'='Reservation Fee Applied' then jsonb_set(p,'{amount}',to_jsonb((p->>'amount')::numeric-recognized_credit)) else p end)
      from jsonb_array_elements(draft.source_metadata->'payment_splits') p
      where p->>'method'<>'Reservation Fee Applied' or (p->>'amount')::numeric>recognized_credit$new$);
  if strpos(definition,'(p->>''amount'')::numeric-recognized_credit')=0 then raise exception 'Review POS payment split allocation'; end if;
  execute definition;
end $$;
notify pgrst,'reload schema';
commit;
