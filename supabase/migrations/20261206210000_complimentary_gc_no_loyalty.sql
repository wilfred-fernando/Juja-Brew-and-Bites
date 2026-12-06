begin;
create or replace function public.complimentary_gc_loyalty_exclusion(p_source text,p_id uuid)
returns numeric language sql stable security definer set search_path=public as $$
 with redeemed as (
 select r.amount,b.stock_purpose from public.booking_gc_redemptions r
 join public.booking_gc_certificates c on c.id=r.certificate_id
 join public.booking_gc_batches b on b.id=c.batch_id
 where (p_source='order' and r.order_id=p_id) or (p_source='web_order' and r.web_order_id=p_id)
 ), totals as (select coalesce(sum(amount) filter(where stock_purpose='complimentary'),0) complimentary from redeemed), bill as (
 select coalesce((o.source_metadata->>'gc_amount')::numeric,o.net_amount) applied from public.orders o where p_source='order' and o.id=p_id
 union all select w.gc_amount from public.web_orders w where p_source='web_order' and w.id=p_id
 ) select greatest(0,least(t.complimentary,coalesce((select applied from bill limit 1),0))) from totals t;
$$;
revoke all on function public.complimentary_gc_loyalty_exclusion(text,uuid) from public;
CREATE OR REPLACE FUNCTION public.award_loyalty_points_for_order(p_order_id uuid, p_member_id uuid, p_points numeric, p_sale_total numeric DEFAULT 0)
 RETURNS loyalty_members
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_order public.orders%rowtype;
  v_member public.loyalty_members%rowtype;
  v_points numeric(12, 2) := round(greatest(coalesce(p_points, 0), 0)::numeric, 2);
  v_sale_total numeric(12, 2) := round(greatest(coalesce(p_sale_total, 0), 0)::numeric, 2);
  v_visit_stamp timestamptz := now();
begin
  if p_member_id is null then raise exception 'Loyalty member is required.'; end if;

  select * into v_member
  from public.loyalty_members
  where id = p_member_id
  for update;
  if not found then raise exception 'Loyalty member was not found.'; end if;
  if p_order_id is null or v_points <= 0 then return v_member; end if;

  select * into v_order
  from public.orders
  where id = p_order_id
  for update;
  if not found then raise exception 'Order was not found for loyalty award.'; end if;
  if public.booking_order_excludes_loyalty(v_order) then return v_member; end if;

  if coalesce(v_order.loyalty_points_awarded, 0) > 0
     or v_order.loyalty_points_awarded_at is not null then
    insert into public.loyalty_point_award_events (
      member_id, source_type, source_id, receipt_number, points_awarded,
      sale_total, points_balance_after, available_points_after, awarded_at
    ) values (
      p_member_id, 'order', p_order_id, v_order.receipt_number,
      coalesce(v_order.loyalty_points_awarded, v_points), v_sale_total,
      v_member."Points balance", v_member."Available points",
      coalesce(v_order.loyalty_points_awarded_at, v_visit_stamp)
    ) on conflict (source_type, source_id) do nothing;
    return v_member;
  end if;

  -- Complimentary tender is consumed first and earns no points; paid remainder retains existing eligibility.
  v_points := round(greatest(0,v_points-public.complimentary_gc_loyalty_exclusion('order',p_order_id)*0.04),2);
  v_points := public.juja_points_after_stamp_exclusion(p_member_id,'order',p_order_id,v_points);
  update public.loyalty_members
  set "Points balance" = round((coalesce("Points balance", 0) + v_points)::numeric, 2),
      "Available points" = round((coalesce("Available points", 0) + v_points)::numeric, 2),
      "Total visits" = coalesce("Total visits", 0) + 1,
      "Total spent" = round((coalesce("Total spent", 0) + v_sale_total)::numeric, 2),
      "First visit" = coalesce("First visit", v_visit_stamp::text),
      "Last visit" = v_visit_stamp::text
  where id = p_member_id
  returning * into v_member;

  update public.orders
  set loyalty_points_awarded = v_points,
      loyalty_points_awarded_at = v_visit_stamp,
      customer_id = p_member_id,
      loyalty_member_id = p_member_id,
      customer_name = v_member.customer_name
  where id = p_order_id
  returning * into v_order;

  insert into public.loyalty_point_award_events (
    member_id, source_type, source_id, receipt_number, points_awarded,
    sale_total, points_balance_after, available_points_after, awarded_at
  ) values (
    p_member_id, 'order', p_order_id, v_order.receipt_number, v_points,
    v_sale_total, v_member."Points balance", v_member."Available points", v_visit_stamp
  ) on conflict (source_type, source_id) do nothing;

  return v_member;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.award_loyalty_points_for_web_order(p_web_order_id uuid, p_member_id uuid, p_points numeric, p_sale_total numeric DEFAULT 0)
 RETURNS loyalty_members
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_points numeric(12, 2) := round(greatest(coalesce(p_points, 0), 0)::numeric, 2);
  v_sale_total numeric(12, 2) := round(greatest(coalesce(p_sale_total, 0), 0)::numeric, 2);
  v_member public.loyalty_members%rowtype;
  v_web_order public.web_orders%rowtype;
  v_visit_stamp timestamptz := now();
begin
  if p_web_order_id is null then raise exception 'Web order id is required.'; end if;
  if p_member_id is null then raise exception 'Loyalty member id is required.'; end if;

  select * into v_member
  from public.loyalty_members
  where id = p_member_id
  for update;
  if not found then raise exception 'Loyalty member % was not found.', p_member_id; end if;

  select * into v_web_order
  from public.web_orders
  where id = p_web_order_id
  for update;
  if not found then raise exception 'Web order % was not found.', p_web_order_id; end if;
  if public.booking_order_excludes_loyalty(jsonb_populate_record(null::public.orders,to_jsonb(v_web_order))) then return v_member; end if;

  if coalesce(v_web_order.loyalty_points_awarded, 0) > 0
     or v_web_order.loyalty_points_awarded_at is not null then
    insert into public.loyalty_point_award_events (
      member_id, source_type, source_id, receipt_number, points_awarded,
      sale_total, points_balance_after, available_points_after, awarded_at
    ) values (
      p_member_id, 'web_order', p_web_order_id,
      coalesce(v_web_order.receipt_number, 'WEB-' || upper(left(replace(p_web_order_id::text, '-', ''), 8))),
      coalesce(v_web_order.loyalty_points_awarded, v_points),
      coalesce(v_web_order.loyalty_sale_total, v_sale_total),
      v_member."Points balance", v_member."Available points",
      coalesce(v_web_order.loyalty_points_awarded_at, v_visit_stamp)
    ) on conflict (source_type, source_id) do nothing;
    return v_member;
  end if;

  -- Complimentary tender is consumed first and earns no points; paid remainder retains existing eligibility.
  v_points := round(greatest(0,v_points-public.complimentary_gc_loyalty_exclusion('web_order',p_web_order_id)*0.04),2);
  v_points := public.juja_points_after_stamp_exclusion(p_member_id,'web_order',p_web_order_id,v_points);
-- Record zero-point stamp purchases and their member association.

  update public.loyalty_members
  set "Points balance" = round((coalesce("Points balance", 0) + v_points)::numeric, 2),
      "Available points" = round((coalesce("Available points", 0) + v_points)::numeric, 2),
      "Total visits" = coalesce("Total visits", 0) + 1,
      "Total spent" = round((coalesce("Total spent", 0) + v_sale_total)::numeric, 2),
      "First visit" = coalesce("First visit", v_visit_stamp::text),
      "Last visit" = v_visit_stamp::text
  where id = p_member_id
  returning * into v_member;

  update public.web_orders
  set loyalty_member_id = p_member_id,
      loyalty_points_awarded = v_points,
      loyalty_points_awarded_at = v_visit_stamp,
      loyalty_sale_total = v_sale_total,
      customer_name = coalesce(customer_name, v_member.customer_name)
  where id = p_web_order_id
  returning * into v_web_order;

  insert into public.loyalty_point_award_events (
    member_id, source_type, source_id, receipt_number, points_awarded,
    sale_total, points_balance_after, available_points_after, awarded_at
  ) values (
    p_member_id, 'web_order', p_web_order_id,
    coalesce(v_web_order.receipt_number, 'WEB-' || upper(left(replace(p_web_order_id::text, '-', ''), 8))),
    v_points, v_sale_total, v_member."Points balance", v_member."Available points", v_visit_stamp
  ) on conflict (source_type, source_id) do nothing;

  return v_member;
end;
$function$
;
notify pgrst,'reload schema';
commit;
