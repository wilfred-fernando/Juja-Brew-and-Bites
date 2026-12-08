begin;

create table public.function_room_slot_closures (
  id uuid primary key default gen_random_uuid(),
  business_date date not null,
  start_at timestamptz not null,
  end_at timestamptz not null check (end_at > start_at),
  exclude using gist (tstzrange(start_at, end_at, '[)') with &&)
);
create index on public.function_room_slot_closures (business_date);
alter table public.function_room_slot_closures enable row level security;
revoke all on public.function_room_slot_closures from public, anon, authenticated;
grant select on public.function_room_slot_closures to anon, authenticated, service_role;
create policy read_function_room_closures on public.function_room_slot_closures for select using (true);

create function public.set_function_room_slot_closed(p_start_at timestamptz, p_reopen_id uuid default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and lower(role) = 'super_admin') then
    raise exception using errcode = '42501', message = 'Super Admin access is required.';
  end if;
  perform pg_advisory_xact_lock(hashtext('function_room_slot_closures'));
  if p_reopen_id is not null then
    delete from public.function_room_slot_closures where id = p_reopen_id;
    return;
  end if;
  if p_start_at is null or p_start_at <= now() then
    raise exception 'Select a future slot.';
  end if;
  if exists (
    select 1 from public.function_room_bookings b
    where b.status in ('pending', 'confirmed', 'cancellation_requested')
      and not (b.status = 'pending' and b.payment_status is not distinct from 'waiting_for_payment'
        and b.payment_proof_url is null and b.created_at <= now() - interval '24 hours')
      and b.start_at < p_start_at + interval '3 hours' and b.end_at > p_start_at
  ) then
    raise exception 'This slot overlaps an existing booking.';
  end if;
  insert into public.function_room_slot_closures (business_date, start_at, end_at)
  values ((p_start_at at time zone 'Asia/Manila')::date, p_start_at, p_start_at + interval '3 hours');
exception when exclusion_violation then
  raise exception 'This slot overlaps an existing closure.';
end;
$$;
revoke all on function public.set_function_room_slot_closed(timestamptz, uuid) from public, anon;
grant execute on function public.set_function_room_slot_closed(timestamptz, uuid) to authenticated;

create function public.enforce_function_room_slot_closure()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status not in ('pending', 'confirmed', 'cancellation_requested') then return new; end if;
  if tg_op = 'UPDATE' then
    if (new.start_at, new.end_at) is not distinct from (old.start_at, old.end_at)
      and old.status in ('pending', 'confirmed', 'cancellation_requested')
      and not (old.status = 'pending' and old.payment_status is not distinct from 'waiting_for_payment'
        and old.payment_proof_url is null and old.created_at <= now() - interval '24 hours') then return new; end if;
  end if;
  perform pg_advisory_xact_lock(hashtext('function_room_slot_closures'));
  if exists (select 1 from public.function_room_slot_closures c
    where c.start_at < new.end_at and c.end_at > new.start_at) then
    raise exception using errcode = '23P01', message = 'This schedule overlaps a closed function-room slot.';
  end if;
  return new;
end;
$$;
create trigger enforce_function_room_slot_closure
after insert or update on public.function_room_bookings
for each row execute function public.enforce_function_room_slot_closure();
notify pgrst, 'reload schema';
commit;
