alter table public.booking_gc_batches add column stock_purpose text not null default 'sale'
  check (stock_purpose in ('sale','complimentary'));
alter table public.booking_gc_batches add column gift_reason text;
alter table public.booking_gc_batches add constraint complimentary_gc_no_sale check (
  stock_purpose <> 'complimentary' or
  (purchase_id is null and booking_id is null and stock_request_key is not null
   and certificate_format='physical' and email_status='not_required'
   and length(trim(gift_reason)) between 3 and 500)
);

-- Preserve the installed expiry expression and extend six-month validity to gifts.
do $$
declare expression text;
begin
 select pg_get_expr(d.adbin,d.adrelid) into expression
 from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum
 where d.adrelid='public.booking_gc_batches'::regclass and a.attname='expires_at';
 if expression is null or position('purchase_id IS NOT NULL' in expression)=0 then
   raise exception 'Unknown e-GC expiry expression; migration stopped';
 end if;
 expression:=replace(expression,'purchase_id IS NOT NULL', '(purchase_id IS NOT NULL OR stock_purpose = ''complimentary'')');
 alter table public.booking_gc_batches drop column expires_at;
 execute 'alter table public.booking_gc_batches add column expires_at timestamptz generated always as ('||expression||') stored';
end $$;

create function public.generate_complimentary_gc_stock(p_request_key uuid,p_quantity integer,p_actor uuid,p_reason text)
returns void language plpgsql security definer set search_path=public as $$
begin
 if not exists(select 1 from public.profiles where id=p_actor and lower(role) in ('admin','super_admin')) then raise exception 'Admin access required'; end if;
 if p_request_key is null or p_quantity is null or p_quantity<1 or p_quantity>100 then raise exception 'Choose 1-100 certificates'; end if;
 if p_reason is null or length(trim(p_reason)) not between 3 and 500 then raise exception 'Enter a gift purpose or recipient (3-500 characters)'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_key::text,0));
 if exists(select 1 from public.booking_gc_batches where stock_request_key=p_request_key) then
   if (select count(*) from public.booking_gc_batches where stock_request_key=p_request_key and stock_created_by=p_actor and stock_purpose='complimentary' and gift_reason=trim(p_reason)) <> p_quantity then
     raise exception 'Generation request does not match existing stock';
   end if;
   return;
 end if;
 perform public.generate_physical_gc_stock(p_request_key,p_quantity,p_actor);
 update public.booking_gc_batches set stock_purpose='complimentary',gift_reason=trim(p_reason),
   customer_name='Owner gift / complimentary',status='approved',approved_by=p_actor,approved_at=now()
 where stock_request_key=p_request_key;
 update public.booking_gc_certificates set status='active'
 where batch_id in (select id from public.booking_gc_batches where stock_request_key=p_request_key);
end $$;
revoke all on function public.generate_complimentary_gc_stock(uuid,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.generate_complimentary_gc_stock(uuid,integer,uuid,text) to service_role;

-- Purpose cannot be changed later to evade the no-sale constraint.
create function public.protect_complimentary_gc_purpose() returns trigger
language plpgsql set search_path=public as $$
begin
 if old.stock_purpose='complimentary' and
 (new.stock_purpose is distinct from old.stock_purpose or new.gift_reason is distinct from old.gift_reason) then
   raise exception 'Complimentary certificate purpose cannot be changed';
 end if;
 return new;
end $$;
create trigger protect_complimentary_gc_purpose before update on public.booking_gc_batches
for each row execute function public.protect_complimentary_gc_purpose();
