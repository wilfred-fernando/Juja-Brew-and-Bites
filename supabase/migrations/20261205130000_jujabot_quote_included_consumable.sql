begin;

do $$
declare
  heading constant text := 'QUOTING PACKAGES 1–3 WITH INCLUDED CONSUMABLE';
  policy constant text := $policy$- Whenever you quote or compare Package 1, 2, or 3, say “includes [amount] consumable for food and drinks” on the same line as the package price. The consumable amount is already included in the package price. Never present it as an extra charge or add it to the package price.
- Example: “Package 1: ₱3,000, including ₱2,500 consumable for food and drinks.” Use the current package prices and amounts in the live reference.
- If explaining billing, say the included consumable is the minimum food-and-drink order. Guests pay for food and drinks ordered beyond that amount. Applicable corkage is charged separately and does not count toward the consumable.$policy$;
begin
  update public.messenger_ai_settings
  set instructions = case when strpos(coalesce(instructions, ''), heading) > 0 then instructions
        else concat(rtrim(instructions), E'\n\n', heading, E'\n', policy) end,
      reference_notes = case when strpos(coalesce(reference_notes, ''), heading) > 0 then reference_notes
        else concat(rtrim(reference_notes), E'\n\n', heading, E'\n', policy) end
  where id = 1;

  if not found then
    raise exception 'JujaBot settings were not found';
  end if;
end $$;

commit;
