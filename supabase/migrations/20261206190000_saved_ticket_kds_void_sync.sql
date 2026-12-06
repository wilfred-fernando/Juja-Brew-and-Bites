begin;
set local lock_timeout = '5s';

-- Retain the original cart identity across discount splits and added KDS batches.
create or replace function public.saved_ticket_kds_line_key(item jsonb)
returns text language sql immutable set search_path = public as $$
  select nullif(regexp_replace(regexp_replace(lower(coalesce(
    nullif(item->>'kdsSourceCartItemId',''), nullif(item->>'cartItemId',''),
    nullif(item->>'id',''), nullif(item->>'menuItemId',''), item->>'menu_item_id')),
    '-add-[0-9]+-[0-9]+$', ''), '-regular-[0-9a-f-]{36}$', ''), '');
$$;

create or replace function public.sync_saved_ticket_kds_voids()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  line_key text;
  remaining numeric;
  card public.kds_tickets%rowtype;
  item jsonb;
  next_items jsonb;
  quantity numeric;
  kept numeric;
  stamp text := to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  -- Only reductions/voids are synchronized here. New orders keep their own batches.
  for line_key, remaining in
    with old_quantities as (
      select public.saved_ticket_kds_line_key(value) as key,
        sum(greatest(coalesce(nullif(value->>'quantity',''),nullif(value->>'qty',''),'1')::numeric,0)) as qty
      from jsonb_array_elements(coalesce(old.items,'[]'::jsonb))
      where not public.saved_ticket_item_is_voided(value) group by 1
    ), new_quantities as (
      select public.saved_ticket_kds_line_key(value) as key,
        sum(greatest(coalesce(nullif(value->>'quantity',''),nullif(value->>'qty',''),'1')::numeric,0)) as qty
      from jsonb_array_elements(coalesce(new.items,'[]'::jsonb))
      where not public.saved_ticket_item_is_voided(value) group by 1
    )
    select prior.key,coalesce(current.qty,0) from old_quantities prior
    left join new_quantities current on current.key=prior.key
    where prior.key is not null and prior.qty>coalesce(current.qty,0)
  loop
    for card in select * from public.kds_tickets k
      where k.source_type='pos' and k.store_id=new.store_id::text
        and (k.source_id=new.id::text or starts_with(k.source_id,new.id::text||':batch:'))
      order by k.created_at,k.id for update
    loop
      next_items := '[]'::jsonb;
      for item in select value from jsonb_array_elements(coalesce(card.items,'[]'::jsonb))
      loop
        if public.saved_ticket_kds_line_key(item)=line_key and not public.saved_ticket_item_is_voided(item) then
          quantity := greatest(coalesce(nullif(item->>'quantity',''),nullif(item->>'qty',''),'1')::numeric,0);
          kept := least(quantity,remaining);
          remaining := greatest(remaining-kept,0);
          if kept<quantity then
            if kept=0 then
              item := item || jsonb_build_object('voided',true,'isVoided',true,'status','voided',
                'voidedAt',stamp,'voided_at',stamp,'savedTicketLastVoidAt',stamp,
                'savedTicketVoidedQuantity',coalesce((item->>'savedTicketVoidedQuantity')::numeric,0)+quantity);
            else
              item := item || jsonb_build_object('quantity',kept,'qty',kept,
                'savedTicketVoidedQuantity',coalesce((item->>'savedTicketVoidedQuantity')::numeric,0)+quantity-kept,
                'savedTicketLastVoidAt',stamp);
            end if;
          end if;
        end if;
        next_items := next_items || jsonb_build_array(item);
      end loop;
      if next_items is distinct from card.items then
        update public.kds_tickets k set items=next_items,
          status=case when not exists(select 1 from jsonb_array_elements(next_items) v
            where not public.saved_ticket_item_is_voided(v)) then 'voided' else k.status end,
          voided_at=case when not exists(select 1 from jsonb_array_elements(next_items) v
            where not public.saved_ticket_item_is_voided(v)) then coalesce(k.voided_at,clock_timestamp()) else k.voided_at end
        where k.id=card.id;
      end if;
    end loop;
  end loop;
  return new;
end;
$$;
revoke all on function public.sync_saved_ticket_kds_voids() from public;
drop trigger if exists sync_saved_ticket_kds_voids on public.open_tickets;
create trigger sync_saved_ticket_kds_voids after update of items on public.open_tickets
for each row execute function public.sync_saved_ticket_kds_voids();

-- A kitchen terminal with an older card snapshot must not undo a POS void
-- when it subsequently marks the remaining items ready or completed.
create or replace function public.protect_saved_ticket_kds_voids()
returns trigger language plpgsql set search_path = public as $$
declare
  item jsonb;
  prior jsonb;
  protected_items jsonb := '[]'::jsonb;
begin
  if old.source_type<>'pos' then return new; end if;
  for item in select value from jsonb_array_elements(coalesce(new.items,'[]'::jsonb))
  loop
    select value into prior from jsonb_array_elements(coalesce(old.items,'[]'::jsonb))
      where value->>'id'=item->>'id' and value ? 'savedTicketLastVoidAt' limit 1;
    if prior is not null and coalesce((item->>'savedTicketVoidedQuantity')::numeric,0)
      <= coalesce((prior->>'savedTicketVoidedQuantity')::numeric,0) then
      item := item || jsonb_build_object('savedTicketLastVoidAt',prior->>'savedTicketLastVoidAt',
        'savedTicketVoidedQuantity',prior->'savedTicketVoidedQuantity');
      if public.saved_ticket_item_is_voided(prior) then
        item := item || jsonb_build_object('voided',true,'isVoided',true,'status','voided',
          'voidedAt',prior->>'voidedAt','voided_at',prior->>'voided_at');
      else
        -- Legacy POS clients may send a second whole-line void after the
        -- transactional partial void. Keep the authoritative regular remainder.
        if public.saved_ticket_item_is_voided(item) then
          item := (item - 'voidedAt' - 'voided_at' - 'refunded_at') || jsonb_build_object(
            'voided',false,'isVoided',false,'is_voided',false,'status',prior->>'status');
        end if;
        item := item || jsonb_build_object('quantity',least((prior->>'quantity')::numeric,(item->>'quantity')::numeric),
          'qty',least((prior->>'quantity')::numeric,(item->>'quantity')::numeric));
      end if;
    end if;
    protected_items := protected_items || jsonb_build_array(item);
  end loop;
  new.items := protected_items;
  if old.status='voided' and exists(select 1 from jsonb_array_elements(old.items) v where v ? 'savedTicketLastVoidAt') then
    new.status := old.status;
    new.voided_at := old.voided_at;
  end if;
  return new;
end;
$$;
revoke all on function public.protect_saved_ticket_kds_voids() from public;
drop trigger if exists protect_saved_ticket_kds_voids on public.kds_tickets;
create trigger protect_saved_ticket_kds_voids before update on public.kds_tickets
for each row execute function public.protect_saved_ticket_kds_voids();
commit;
