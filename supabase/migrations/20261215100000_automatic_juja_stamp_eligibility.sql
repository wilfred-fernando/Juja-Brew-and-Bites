-- Use the existing receipt ledger and voucher rules for linked customer accounts.
do $$
declare
  definition text := pg_get_functiondef('public.refresh_juja_stamp_card(uuid)'::regprocedure);
  card_lock text := 'select * into card from public.juja_stamp_cards where member_id = p_member_id for update;';
  eligibility text := 'select *, purchased_at>=timestamptz';
  previous_eligibility text := 'select \*, [^\n]*purchased_at>=(timestamptz)';
begin
  if strpos(definition, eligibility)>0 then return; end if;
  if strpos(definition, card_lock)=0 or definition !~ previous_eligibility then
    raise exception 'Unexpected JUJA stamp refresh definition';
  end if;

  definition := replace(definition, card_lock, $body$
  if not exists (
    select 1 from public.loyalty_members
    where id=p_member_id and user_id is not null
  ) then return null; end if;

  insert into public.juja_stamp_cards(member_id)
  values(p_member_id)
  on conflict(member_id) do nothing;

  select * into card from public.juja_stamp_cards where member_id = p_member_id for update;$body$);

  execute regexp_replace(definition, previous_eligibility, eligibility);
end $$;
