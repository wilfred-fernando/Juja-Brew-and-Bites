begin;
CREATE OR REPLACE FUNCTION public.complete_pos_booking_sale(p_key uuid, p_booking_id uuid, p_order jsonb, p_items jsonb, p_voucher_ids uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare excess_refund numeric:=0; advance_total numeric:=0; recognized_credit numeric; actor uuid; booking public.function_room_bookings; voucher public.booking_reservation_vouchers;
  draft public.orders; sale public.orders; settlement public.booking_pos_settlements;
  credit numeric:=0; paid numeric; credit_paid numeric; used integer; shift_row public.cashier_pos;
begin
  select * into draft from jsonb_populate_record(null::public.orders,p_order);
  actor:=public.booking_pos_actor(draft.store_id);
  
  if p_key is null then raise exception 'Checkout key required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_key::text,0));
  select * into booking from public.function_room_bookings where id=p_booking_id for update; perform pg_advisory_xact_lock(hashtextextended('reservation_shift:'||draft.store_id,0));
  select * into settlement from public.booking_pos_settlements where booking_id=p_booking_id;
  if settlement.booking_id is not null then
    if settlement.checkout_key<>p_key or settlement.cashier_id<>actor or settlement.store_id<>draft.store_id then
      raise exception 'Booking already has a final receipt';
    end if;
    select * into sale from public.orders where id=settlement.order_id;
    return jsonb_build_object('order',to_jsonb(sale),'replayed',true);
  end if;
  if booking.id is null or booking.status<>'confirmed' then raise exception 'Select a confirmed booking'; end if;
  if draft.source_web_order_id is not null then raise exception 'A web order cannot settle a booking'; end if;
  select * into shift_row from public.cashier_pos where store_id::text=draft.store_id
    and (cashier_id=actor or mode='end_day') order by created_at desc limit 1 for update;
  if shift_row.id is null or shift_row.mode<>'open' or shift_row.cashier_id is distinct from actor then
    raise exception 'Open an online POS shift before settling the booking';
  end if;
  select * into voucher from public.booking_reservation_vouchers where booking_id=p_booking_id for update;
  if voucher.booking_id is not null then
    if voucher.store_id<>draft.store_id or voucher.redeemed_order_id is not null then raise exception 'Reservation voucher is unavailable'; end if;
    credit:=voucher.amount;
  elsif coalesce(booking.deposit_amount,0)>0 and coalesce(booking.payment_method,'')<>'Waived' then
    raise exception 'Record the reservation fee collection before settling this booking';
  end if;
  credit:=credit+public.booking_advance_credit(p_booking_id); if exists(select 1 from public.booking_gc_batches where booking_id=p_booking_id) then raise exception 'Booking fee is in cancellation processing'; end if;
  if draft.net_amount is null or draft.net_amount<0 or draft.net_amount::text in ('NaN','Infinity','-Infinity')
    or draft.total::numeric is distinct from draft.net_amount then raise exception 'Invalid final booking bill'; end if;
  advance_total:=credit;
  excess_refund:=greatest(credit-draft.net_amount,0);
  if excess_refund>0 and voucher.collection_order_id is null and coalesce(voucher.amount,0)>0 then
    raise exception 'Record the original reservation payment receipt before returning excess advance payment';
  end if;
  credit:=least(credit,draft.net_amount);
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)=0 then raise exception 'Sale items required'; end if;
  if exists(select 1 from jsonb_to_recordset(p_items) as i(quantity numeric,net_amount numeric,gross_amount numeric,discount_amount numeric)
    where coalesce(quantity,0)<=0 or quantity::text in ('NaN','Infinity','-Infinity')
    or net_amount is null or net_amount<0 or net_amount::text in ('NaN','Infinity','-Infinity')
    or round(gross_amount-discount_amount,2) is distinct from round(net_amount,2)) then raise exception 'Invalid sale items'; end if;
  if round((select sum(i.net_amount) from jsonb_to_recordset(p_items) as i(net_amount numeric))
    -coalesce((draft.source_metadata->'order_discount'->>'amount')::numeric,0),2) is distinct from draft.net_amount
    or round(draft.gross_amount-draft.discount_amount,2) is distinct from draft.net_amount then raise exception 'Items do not match sale total'; end if;
  select coalesce(sum(amount),0),coalesce(sum(case when method='Reservation Fee Applied' then amount else 0 end),0)
    into paid,credit_paid from jsonb_to_recordset(draft.source_metadata->'payment_splits') as p(method text,amount numeric);
  if paid is distinct from draft.net_amount or credit_paid<>credit or
    exists(select 1 from jsonb_to_recordset(draft.source_metadata->'payment_splits') as p(method text,amount numeric)
      where amount is null or amount<=0 or amount::text in ('NaN','Infinity','-Infinity')
      or method is null or method not in ('Cash','Card','QRPH','Gcash','Reservation Fee Applied')) then
    raise exception 'Payment breakdown must cover the bill and match the reservation voucher';
  end if;
  if nullif(draft.source_metadata->>'open_ticket_id','') is not null then
    perform id from public.open_tickets where id=(draft.source_metadata->>'open_ticket_id')::uuid and store_id::text=draft.store_id
      and order_type='VIP Booking '||p_booking_id::text for update;
    if not found then raise exception 'Saved ticket is unavailable'; end if;
    if exists(select 1 from public.orders where source_metadata->>'open_ticket_id'=draft.source_metadata->>'open_ticket_id') then raise exception 'Saved ticket already charged'; end if;
  end if;
  if coalesce(draft.receipt_number,'')='' then raise exception 'Receipt required'; end if;
  draft.id:=gen_random_uuid();
  draft.cashier_id:=actor; draft.branch_id:=draft.store_id; draft.status:='paid'; draft.paid_at:=now();
  draft.customer_name:=booking.customer_name;
  draft.dining_option:='VIP Booking '||booking.id::text;
  draft.order_type:=draft.dining_option;
  draft.source_metadata:=coalesce(draft.source_metadata,'{}') || jsonb_build_object(
    'booking_id',booking.id,'reservation_booking_name',booking.customer_name,'reservation_credit',credit,'reservation_voucher_code',voucher.code,
    'reservation_remaining_collected',draft.net_amount-credit,
    'reservation_advance_total',advance_total,'reservation_excess_refund',excess_refund,
    'reservation_excess_refund_method','Cash','reservation_refund_shift_id',shift_row.id,
    'reservation_bill_total',draft.net_amount,'reservation_bill_subtotal',draft.gross_amount);
  
  recognized_credit:=least(credit,case when voucher.collection_order_id is not null then advance_total else public.booking_advance_credit(p_booking_id) end); if recognized_credit>0 then
    draft.source_metadata:=draft.source_metadata||jsonb_build_object(
      'reservation_collection_order_id',voucher.collection_order_id,'reservation_bill_total',draft.net_amount,
      'reservation_bill_subtotal',draft.gross_amount,'reservation_bill_payments',draft.source_metadata->'payment_splits',
      'reservation_recognized_credit',recognized_credit);
    draft.net_amount:=draft.net_amount-recognized_credit;
    draft.total:=draft.net_amount::text;
    draft.gross_amount:=draft.gross_amount-recognized_credit;
    draft.subtotal:=draft.gross_amount;
    draft.source_metadata:=jsonb_set(draft.source_metadata,'{payment_splits}',
      coalesce((select jsonb_agg(case when p->>'method'='Reservation Fee Applied' then jsonb_set(p,'{amount}',to_jsonb((p->>'amount')::numeric-recognized_credit)) else p end)
      from jsonb_array_elements(draft.source_metadata->'payment_splits') p
      where p->>'method'<>'Reservation Fee Applied' or (p->>'amount')::numeric>recognized_credit),'[]'::jsonb));
    select case when count(*)=0 then 'Reservation Fee Applied' when count(*)=1 then min(p->>'method')
      else string_agg((p->>'method')||' '||(p->>'amount'),' + ') end into draft.payment_method
      from jsonb_array_elements(draft.source_metadata->'payment_splits') p;
    draft.source_metadata:=jsonb_set(draft.source_metadata,'{payment_label}',to_jsonb(draft.payment_method));
    with ordered as (select item,ord,(item->>'net_amount')::numeric net,
      sum((item->>'net_amount')::numeric) over(order by ord) cumulative,
      sum((item->>'net_amount')::numeric) over() total
      from jsonb_array_elements(p_items) with ordinality x(item,ord)), allocated as (
      select *,round(recognized_credit*cumulative/total,2)-round(recognized_credit*(cumulative-net)/total,2) applied from ordered)
    select jsonb_agg(item||jsonb_build_object('gross_amount',(item->>'gross_amount')::numeric-applied,
      'net_amount',net-applied,'line_total',net-applied,'source_metadata',coalesce(item->'source_metadata','{}')||
        jsonb_build_object('reservation_recognized_credit',applied,'reservation_original_line_net',net)) order by ord)
      into p_items from allocated;
  end if;
  insert into public.booking_pos_settlements(booking_id,order_id,checkout_key,store_id,cashier_id)
  
    values(booking.id,draft.id,p_key,draft.store_id,actor);
  if credit>0 then update public.booking_reservation_vouchers set redeemed_order_id=draft.id,redeemed_at=now() where booking_id=booking.id; end if;
  perform set_config('juja.booking_checkout_key',p_key::text,true);
  insert into public.orders(id,order_number,receipt_number,receipt_sequence,receipt_date,store_id,branch_id,customer_id,loyalty_member_id,customer_name,items,subtotal,total,discount,gross_amount,discount_amount,net_amount,order_type,cashier_id,paid_at,status,payment_method,source_metadata,dining_option,refund_amount,refund_reason)
  values(draft.id,draft.order_number,draft.receipt_number,draft.receipt_sequence,draft.receipt_date,draft.store_id,draft.branch_id,draft.customer_id,draft.loyalty_member_id,draft.customer_name,draft.items,draft.subtotal,draft.total,draft.discount,draft.gross_amount,draft.discount_amount,draft.net_amount,draft.order_type,draft.cashier_id,draft.paid_at,draft.status,draft.payment_method,draft.source_metadata,draft.dining_option,excess_refund,case when excess_refund>0 then 'Excess booking advance returned in cash at final settlement' else null end) returning * into sale;
  insert into public.order_items(order_id,menu_item_id,name,category_name,quantity,unit_price,line_total,gross_amount,discount_amount,net_amount,source_metadata)
    select sale.id,i.menu_item_id,i.name,i.category_name,i.quantity,i.unit_price,i.line_total,i.gross_amount,i.discount_amount,i.net_amount,i.source_metadata from jsonb_populate_recordset(null::public.order_items,p_items) i;
  if coalesce(cardinality(p_voucher_ids),0)>0 then
    perform id from public.vouchers where id=any(p_voucher_ids) order by id for update;
    update public.vouchers set status='redeemed',redeemed_at=now() where id=any(p_voucher_ids)
      and coalesce(status,'active') in ('active','available') and redeemed_at is null and (expires_at is null or expires_at>now());
    get diagnostics used=row_count;
    if used<>cardinality(p_voucher_ids) then raise exception 'A loyalty voucher is no longer available'; end if;
  end if;
  if nullif(draft.source_metadata->>'discount_claim_key','') is not null then
    perform public.complete_pos_discount_claims((draft.source_metadata->>'discount_claim_key')::uuid,sale.id,sale.receipt_number);
  end if;
  return jsonb_build_object('order',to_jsonb(sale),'replayed',false);
end $function$
;
notify pgrst,'reload schema';
commit;
