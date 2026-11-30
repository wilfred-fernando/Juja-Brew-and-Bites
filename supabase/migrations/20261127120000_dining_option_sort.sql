create or replace function public.reorder_pos_dining_options(p_store_id text, p_ids text[])
returns void language plpgsql set search_path = public, pg_temp as $$
begin
  lock table public.pos_dining_options in share row exclusive mode;
  if coalesce(cardinality(p_ids), 0) not between 1 and 1000
    or cardinality(p_ids) <> (select count(distinct id) from unnest(p_ids) ids(id))
    or cardinality(p_ids) <> (select count(*) from public.pos_dining_options where store_id::text = p_store_id)
    or exists (
      select 1 from unnest(p_ids) ids(id) where not exists (
        select 1 from public.pos_dining_options d where d.store_id::text = p_store_id and d.id::text = ids.id
      )
    ) then
    raise exception using errcode = '22023', message = 'Dining option list changed. Refresh and retry.';
  end if;

  update public.pos_dining_options d set sort_order = requested.position - 1
  from unnest(p_ids) with ordinality requested(id, position)
  where d.store_id::text = p_store_id and d.id::text = requested.id;
end;
$$;
revoke all on function public.reorder_pos_dining_options(text, text[]) from public, anon, authenticated;
grant execute on function public.reorder_pos_dining_options(text, text[]) to service_role;
notify pgrst, 'reload schema';
