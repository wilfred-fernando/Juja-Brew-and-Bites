begin;

update public.messenger_ai_settings
set instructions = concat(
  rtrim(coalesce(instructions, '')),
  case
    when position('CURRENT FUNCTION-ROOM BRANCH' in coalesce(instructions, '')) > 0 then ''
    else E'\n\nCURRENT FUNCTION-ROOM BRANCH\n- The function room is currently available only at Pasong Tamo Branch.\n- For function-room, event, venue-rental, capacity, package, availability, or booking inquiries, assume Pasong Tamo Branch and never ask the customer which branch they prefer.\n- This current branch rule overrides older conversations, saved customer memory, and learned answers.'
  end
)
where id = 1;

update public.messenger_ai_settings
set reference_notes = concat(
  rtrim(coalesce(reference_notes, '')),
  case
    when position('FUNCTION-ROOM BRANCH' in coalesce(reference_notes, '')) > 0 then ''
    else E'\n\nFUNCTION-ROOM BRANCH\n- Function-room inquiries and bookings currently apply only to Pasong Tamo Branch. Do not ask customers to choose or confirm a branch for function-room concerns.'
  end
)
where id = 1;

commit;
