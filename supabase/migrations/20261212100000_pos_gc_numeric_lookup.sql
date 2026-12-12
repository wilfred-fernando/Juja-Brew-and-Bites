create function public.search_pos_gift_certificates(p_digits text,p_store_id text)
returns table(code text,amount numeric,expires_at timestamptz,gift_identification text)
language plpgsql security definer set search_path=public as $$
declare actor public.profiles;
begin
 select * into actor from public.profiles where id=auth.uid();
 if actor.id is null or lower(coalesce(actor.role,'')) not in ('cashier','admin','super_admin') then raise exception 'POS access required'; end if;
 if coalesce(trim(p_store_id),'')='' or (lower(actor.role)='cashier' and actor.store_id::text is distinct from p_store_id) then raise exception 'Wrong POS branch'; end if;
 if p_digits is null or p_digits !~ '^[0-9]{4,18}$' then raise exception 'Enter at least 4 digits (maximum 18)'; end if;
 return query select c.code,c.amount,b.expires_at,b.gift_identification
 from public.booking_gc_certificates c join public.booking_gc_batches b on b.id=c.batch_id
 where c.code like 'JUJA-GC-%' and substring(c.code from 9) like '%'||p_digits||'%'
 and c.status='active' and c.redeemed_at is null and b.status='approved' and b.expires_at>statement_timestamp()
 and not exists(select 1 from public.booking_gc_redemptions r where r.certificate_id=c.id)
 order by c.code limit 20;
end $$;
revoke all on function public.search_pos_gift_certificates(text,text) from public,anon;
grant execute on function public.search_pos_gift_certificates(text,text) to authenticated;
notify pgrst,'reload schema';
