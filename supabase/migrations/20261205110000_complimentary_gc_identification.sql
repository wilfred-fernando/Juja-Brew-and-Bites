alter table public.booking_gc_batches add column gift_identification text
 check (gift_identification is null or (stock_purpose='complimentary' and gift_identification ~ '^[A-Z0-9-]{1,10}$'));

create function public.generate_complimentary_gc_stock(p_request_key uuid,p_quantity integer,p_actor uuid,p_reason text,p_identification text)
returns void language plpgsql security definer set search_path=public as $$
declare label text:=nullif(upper(trim(p_identification)), '');
begin
 if label is not null and label !~ '^[A-Z0-9-]{1,10}$' then raise exception 'Identification must be 1-10 letters, numbers or hyphens'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_key::text,0));
 if exists(select 1 from public.booking_gc_batches where stock_request_key=p_request_key and gift_identification is distinct from label) then
   raise exception 'Identification does not match existing batch';
 end if;
 perform public.generate_complimentary_gc_stock(p_request_key,p_quantity,p_actor,p_reason);
 update public.booking_gc_batches set gift_identification=label where stock_request_key=p_request_key;
end $$;
revoke all on function public.generate_complimentary_gc_stock(uuid,integer,uuid,text,text) from public,anon,authenticated;
grant execute on function public.generate_complimentary_gc_stock(uuid,integer,uuid,text,text) to service_role;
