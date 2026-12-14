begin;

-- Keep reusable option templates optional, while allowing each menu item to
-- decide whether its attached group is required and single or multi-select.
create or replace function public.resolve_menu_option_templates()
returns trigger language plpgsql security definer set search_path=public as $$
declare
  g jsonb;
  t public.option_group_templates%rowtype;
  linked jsonb := '[]';
  group_multi_select boolean;
begin
  if new.variants is null then return new; end if;

  for g in select value from jsonb_array_elements(new.variants) loop
    if (
      coalesce((g->>'isRequired')::boolean, false)
      and nullif(g->>'templateId','') is null
    ) or lower(trim(coalesce(g->>'name',''))) in ('variant','variants') then
      linked := linked || jsonb_build_array(g-'templateId');
      continue;
    end if;

    select * into t
    from public.option_group_templates
    where id::text=g->>'templateId'
    for share;
    if not found then
      raise exception 'Attach a saved template for optional option groups.';
    end if;

    group_multi_select := coalesce((g->>'isMultiSelect')::boolean, t.is_multi_select);
    linked := linked || jsonb_build_array(
      public.option_template_group(to_jsonb(t),g) || jsonb_build_object(
        'isRequired', coalesce((g->>'isRequired')::boolean, t.is_required),
        'isMultiSelect', group_multi_select,
        'maxSelection', case
          when not group_multi_select then null
          when g ? 'maxSelection' then nullif(g->>'maxSelection','')::integer
          else t.max_selection
        end
      )
    );
  end loop;

  new.variants := linked;
  return new;
end $$;

commit;
