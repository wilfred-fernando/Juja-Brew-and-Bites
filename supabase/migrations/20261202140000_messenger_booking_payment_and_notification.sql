begin;

alter table public.function_room_bookings
  add column messenger_review_email_claimed_at timestamptz;

create function public.submit_messenger_booking_with_payment(p_page_id text, p_psid text, p_version uuid)
returns uuid language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  draft public.messenger_booking_drafts;
  method text;
  saved_id uuid;
begin
  select * into draft from public.messenger_booking_drafts
    where page_id = p_page_id and psid = p_psid for update;
  if not found or draft.version is distinct from p_version or draft.expires_at <= now() then
    raise exception using errcode = '22023', message = 'This booking request has expired or changed.';
  end if;
  if draft.booking_id is not null then return draft.booking_id; end if;
  method := draft.details->>'paymentMethod';
  if method is null or method not in ('Cash', 'QRPH') then
    raise exception using errcode = '22023', message = 'Choose Cash or QRPH for the reservation fee.';
  end if;
  saved_id := public.submit_messenger_booking(p_page_id, p_psid, p_version);
  update public.function_room_bookings set payment_method = method where id = saved_id;
  return saved_id;
end;
$$;

revoke all on function public.submit_messenger_booking_with_payment(text,text,uuid) from public, anon, authenticated;
grant execute on function public.submit_messenger_booking_with_payment(text,text,uuid) to service_role;
notify pgrst, 'reload schema';
commit;
