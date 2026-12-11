-- Revised loyalty policy: complimentary GCs do not reduce rewards, and
-- stamp-bearing purchases may also earn points. Retain compatibility helpers
-- so existing POS/web award callers and stamp refresh functions use the new rule.
create or replace function public.complimentary_gc_loyalty_exclusion(p_source text,p_id uuid)
returns numeric language sql stable security definer set search_path=public as $$
 select 0::numeric;
$$;
revoke all on function public.complimentary_gc_loyalty_exclusion(text,uuid) from public,anon,authenticated;

create or replace function public.juja_points_after_stamp_exclusion(
 p_member_id uuid,p_source_type text,p_source_id uuid,p_points numeric
) returns numeric language plpgsql security definer set search_path=public as $$
begin
 return greatest(coalesce(p_points,0),0);
end $$;
revoke all on function public.juja_points_after_stamp_exclusion(uuid,text,uuid,numeric) from public,anon,authenticated;
notify pgrst,'reload schema';
