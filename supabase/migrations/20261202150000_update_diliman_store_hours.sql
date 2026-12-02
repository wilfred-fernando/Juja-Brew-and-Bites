begin;

do $$
declare
  old_hours constant text := $pattern$((?:Diliman|Congressional Avenue)[^\r\n]*9(?::00)? *AM *(?:[-–—]|to) *)10((?::00)? *PM)$pattern$;
  new_hours constant text := $replacement$\19\2$replacement$;
  current_rule constant text := 'Diliman Branch is open Monday to Saturday, 9 AM to 9 PM, and closed Sunday. Use these current hours over any older conversations, memory, or learned answers.';
begin
  update public.messenger_ai_settings
  set reference_notes = regexp_replace(reference_notes, old_hours, new_hours, 'gi'),
      instructions = concat(
        rtrim(regexp_replace(instructions, old_hours, new_hours, 'gi')),
        case when strpos(coalesce(instructions, ''), current_rule) = 0
          then E'\n\n' || current_rule else '' end
      )
  where id = 1;

  update public.messenger_flow_nodes
  set config = jsonb_set(config, '{text}', to_jsonb(regexp_replace(config->>'text', old_hours, new_hours, 'gi')))
  where config->>'text' ~* old_hours;
end $$;

commit;
