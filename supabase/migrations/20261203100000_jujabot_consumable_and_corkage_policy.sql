begin;

do $$
declare
  heading constant text := 'CURRENT FUNCTION-ROOM CONSUMABLE AND CORKAGE POLICY';
  policy constant text := $policy$- For packages with a consumable amount, treat that amount as the minimum JUJA food-and-drink order. The final food-and-drink bill is based on the total actually ordered, subject to that minimum. Orders above the minimum are charged at their actual total.
- Applicable corkage for outside food or drinks is a separate charge on top of the consumable minimum. Corkage does not count toward meeting that minimum.
- Apply this to Packages 1–3. Packages 4–6 are room-rental-only with corkage included under their package terms. Use the current package-specific amounts and fees, and prioritize this policy over conflicting wording in older chats, saved answers, or package descriptions.$policy$;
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
