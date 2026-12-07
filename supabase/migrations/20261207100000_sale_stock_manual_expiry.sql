-- Use the existing printed identification and validity fields for physical sale stock too.
alter table public.booking_gc_batches drop constraint booking_gc_batches_check;
alter table public.booking_gc_batches add constraint booking_gc_batches_gift_identification_check
 check (gift_identification is null or (certificate_format='physical' and stock_request_key is not null and gift_identification ~ '^[A-Z0-9-]{1,10}$'));
do $$
declare expression text;
begin
 select pg_get_expr(d.adbin,d.adrelid) into expression from pg_attrdef d
 join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum
 where d.adrelid='public.booking_gc_batches'::regclass and a.attname='expires_at';
 if expression is null then raise exception 'Missing expiry expression'; end if;
 alter table public.booking_gc_batches drop column expires_at;
 execute 'alter table public.booking_gc_batches add column expires_at timestamptz generated always as (case when gift_valid_until is not null then ((gift_valid_until + 1)::timestamp at time zone ''Asia/Manila'') else ('||expression||') end) stored';
end $$;
create function public.generate_physical_gc_stock(p_request_key uuid,p_quantity integer,p_actor uuid,p_identification text,p_valid_until date)
returns void language plpgsql security definer set search_path=public as $$
declare label text:=nullif(upper(trim(p_identification)), '');
begin
 if not exists(select 1 from public.profiles where id=p_actor and lower(role) in ('admin','super_admin')) then raise exception 'Admin access required'; end if;
 if p_request_key is null or p_quantity is null or p_quantity<1 or p_quantity>100 then raise exception 'Choose 1-100 certificates'; end if;
 if label is not null and label !~ '^[A-Z0-9-]{1,10}$' then raise exception 'Identification must be 1-10 letters, numbers or hyphens'; end if;
 if p_valid_until is null or not isfinite(p_valid_until) then raise exception 'Expiration date is required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_key::text,0));
 if exists(select 1 from public.booking_gc_batches where stock_request_key=p_request_key) then
  if (select count(*) from public.booking_gc_batches where stock_request_key=p_request_key and stock_created_by=p_actor and stock_purpose='sale' and gift_identification is not distinct from label and gift_valid_until=p_valid_until) <> p_quantity then
   raise exception 'Generation request does not match existing stock';
  end if;
  return;
 end if;
 if p_valid_until < (now() at time zone 'Asia/Manila')::date then raise exception 'Expiration date cannot be in the past'; end if;
 perform public.generate_physical_gc_stock(p_request_key,p_quantity,p_actor);
 update public.booking_gc_batches set gift_identification=label,gift_valid_until=p_valid_until where stock_request_key=p_request_key;
end $$;
revoke all on function public.generate_physical_gc_stock(uuid,integer,uuid,text,date) from public,anon,authenticated;
grant execute on function public.generate_physical_gc_stock(uuid,integer,uuid,text,date) to service_role;
