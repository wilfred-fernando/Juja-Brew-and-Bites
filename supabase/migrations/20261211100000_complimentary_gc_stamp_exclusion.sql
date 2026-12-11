-- Read validated tender codes as well as the ledger so checkout-time stamp
-- triggers see the exclusion before the redemption ledger is inserted.
create or replace function public.complimentary_gc_loyalty_exclusion(p_source text,p_id uuid)
returns numeric language sql stable security definer set search_path=public as $$
 with receipt as (
 select o.source_metadata->'gc_codes' codes,coalesce((o.source_metadata->>'gc_amount')::numeric,0) applied
 from public.orders o where p_source='order' and o.id=p_id
 union all select to_jsonb(w.gc_codes),w.gc_amount from public.web_orders w where p_source='web_order' and w.id=p_id
 ), certificates as (
 select c.id,c.amount from public.booking_gc_certificates c join public.booking_gc_batches b on b.id=c.batch_id
 where b.stock_purpose='complimentary' and (
 exists(select 1 from public.booking_gc_redemptions r where r.certificate_id=c.id and
 ((p_source='order' and r.order_id=p_id) or (p_source='web_order' and r.web_order_id=p_id)))
 or c.code in (select jsonb_array_elements_text(case when jsonb_typeof(codes)='array' then codes else '[]'::jsonb end) from receipt))
 ) select greatest(0,least(coalesce((select sum(amount) from certificates),0),coalesce((select applied from receipt limit 1),0)));
$$;
revoke all on function public.complimentary_gc_loyalty_exclusion(text,uuid) from public,anon,authenticated;

create function public.juja_gc_stamp_line_net(line jsonb) returns numeric
language sql immutable set search_path=public as $$
 select greatest(0,coalesce(nullif(line->>'net_amount','')::numeric,nullif(line->>'line_total','')::numeric,
 coalesce(nullif(line->>'unitPrice','')::numeric,nullif(line->>'unit_price','')::numeric,0)*coalesce(nullif(line->>'quantity','')::numeric,0)
 -coalesce(nullif(line->>'discountAmount','')::numeric,nullif(line->>'discount_amount','')::numeric,0)))
 /nullif(greatest(coalesce(nullif(line->>'quantity','')::numeric,0),0),0)*public.juja_stamp_line_quantity(line);
$$;
revoke all on function public.juja_gc_stamp_line_net(jsonb) from public,anon,authenticated;

-- Match the existing point policy: complimentary tender first offsets
-- point-eligible non-stamp spend, then the remaining gift value offsets drinks.
do $$
declare definition text; anchor text;
begin
 definition:=pg_get_functiondef('public.refresh_juja_stamp_card(uuid)'::regprocedure);
 anchor:=$old$  ), quantities as (
    select l.id,l.source_type,c.stamp_kind,public.juja_stamp_line_quantity(l.line) quantity
    from lines l join public.juja_stamp_categories c on c.category_name=lower(trim(l.category)) where l.can_earn
  ), totals as ($old$;
 if position(anchor in definition)=0 then raise exception 'Stamp refresh changed; review required'; end if;
 definition:=replace(definition,anchor,$new$  ), gc_funding as (
    select p.id,p.source_type,greatest(0,g.amount-public.juja_points_after_stamp_exclusion(
      p_member_id,case when p.priority=0 then 'order' else 'web_order' end,p.physical_id,g.amount*0.04)/0.04) excluded
    from purchases p cross join lateral (select public.complimentary_gc_loyalty_exclusion(
      case when p.priority=0 then 'order' else 'web_order' end,p.physical_id) amount) g
  ), stamp_lines as (
    select l.*,c.stamp_kind,public.juja_stamp_line_quantity(l.line) eligible_quantity,
      coalesce(public.juja_gc_stamp_line_net(l.line),0) eligible_net
    from lines l join public.juja_stamp_categories c on c.category_name=lower(trim(l.category)) where l.can_earn
  ), funded_lines as (
    select l.*,coalesce(sum(eligible_net) over(partition by source_type,id order by line_key
      rows between unbounded preceding and 1 preceding),0) previous_net from stamp_lines l
  ), quantities as (
    select l.id,l.source_type,l.stamp_kind,
      case when g.excluded<=0 then l.eligible_quantity when l.eligible_net<=0 then 0
      else greatest(0,least(l.eligible_quantity,floor(
        greatest(0,l.eligible_net-greatest(0,g.excluded-l.previous_net))*l.eligible_quantity/l.eligible_net)))::integer end quantity
    from funded_lines l join gc_funding g on g.id=l.id and g.source_type=l.source_type
  ), totals as ($new$);
 execute definition;
end $$;
notify pgrst,'reload schema';

-- Deduct complimentary tender after stamp-bearing spend to avoid gift-funded points.
do $$ declare definition text; anchor text; replacement text; begin
 definition:=pg_get_functiondef('public.award_loyalty_points_for_order(uuid,uuid,numeric,numeric)'::regprocedure);
 anchor:=$old$  v_points := round(greatest(0,v_points-public.complimentary_gc_loyalty_exclusion('order',p_order_id)*0.04),2);
  v_points := public.juja_points_after_stamp_exclusion(p_member_id,'order',p_order_id,v_points);$old$;
 replacement:=$new$  v_points := public.juja_points_after_stamp_exclusion(p_member_id,'order',p_order_id,v_points);
  v_points := round(greatest(0,v_points-public.complimentary_gc_loyalty_exclusion('order',p_order_id)*0.04),2);$new$;
 if position(anchor in definition)=0 then raise exception 'Point award function changed; review required'; end if;
 execute replace(definition,anchor,replacement);
 definition:=pg_get_functiondef('public.award_loyalty_points_for_web_order(uuid,uuid,numeric,numeric)'::regprocedure);
 anchor:=$old$  v_points := round(greatest(0,v_points-public.complimentary_gc_loyalty_exclusion('web_order',p_web_order_id)*0.04),2);
  v_points := public.juja_points_after_stamp_exclusion(p_member_id,'web_order',p_web_order_id,v_points);$old$;
 replacement:=$new$  v_points := public.juja_points_after_stamp_exclusion(p_member_id,'web_order',p_web_order_id,v_points);
  v_points := round(greatest(0,v_points-public.complimentary_gc_loyalty_exclusion('web_order',p_web_order_id)*0.04),2);$new$;
 if position(anchor in definition)=0 then raise exception 'Point award function changed; review required'; end if;
 execute replace(definition,anchor,replacement);
end $$;
