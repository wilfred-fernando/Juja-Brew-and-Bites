-- This receipt was accidentally settled just before the customer joined.
do $$
declare
  definition text := pg_get_functiondef('public.refresh_juja_stamp_card(uuid)'::regprocedure);
  anchor text := 'purchased_at>=card.joined_at and purchased_at>=';
  exception text := '(purchased_at>=card.joined_at or (source_type=''order'' and physical_id=''c0a902a5-8f98-4731-83d1-17e403df5798''::uuid and p_member_id=''ad03f765-98b1-48ce-8a7e-f814a6107233''::uuid)) and purchased_at>=';
begin
  if strpos(definition, exception)>0 then return; end if;
  if length(definition)-length(replace(definition, anchor, ''))<>length(anchor) then
    raise exception 'Unexpected stamp eligibility definition';
  end if;
  execute replace(definition, anchor, exception);
end $$;
