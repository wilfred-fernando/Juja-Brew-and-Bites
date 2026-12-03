begin;

create function public.enforce_outdoor_event_hours()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  local_start timestamp := new.start_at at time zone 'Asia/Manila';
  local_end timestamp := new.end_at at time zone 'Asia/Manila';
begin
  if local_start::date <> local_end::date
    or local_start <> date_trunc('hour', local_start)
    or local_end <> date_trunc('hour', local_end)
    or local_end <= local_start then
    raise exception using errcode = '22023',
      message = 'Outdoor events must start and end on the hour on the same Manila date, with a later end time.';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_outdoor_event_hours() from public, anon, authenticated;

create trigger enforce_outdoor_event_hours
before insert or update of start_at, end_at on public.outdoor_event_bookings
for each row execute function public.enforce_outdoor_event_hours();

commit;
