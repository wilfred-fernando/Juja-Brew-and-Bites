begin;

update public.messenger_ai_settings
set instructions = concat(
  rtrim(coalesce(instructions, '')),
  case
    when position('CURRENT CARD PAYMENT STATUS' in coalesce(instructions, '')) > 0 then ''
    else E'\n\nCURRENT CARD PAYMENT STATUS\n- When a customer asks about paying by credit card, debit card, or card terminal, answer: "Our card payment is currently unavailable."\n- Do not imply that card payment is accepted. This current status overrides older conversations, saved customer memory, and learned answers.'
  end
)
where id = 1;

update public.messenger_ai_settings
set reference_notes = concat(
  rtrim(coalesce(reference_notes, '')),
  case
    when position('CARD PAYMENT' in coalesce(reference_notes, '')) > 0 then ''
    else E'\n\nCARD PAYMENT\n- Card payment is currently unavailable. Available payment methods remain those explicitly listed in the current ordering and booking references.'
  end
)
where id = 1;

commit;
