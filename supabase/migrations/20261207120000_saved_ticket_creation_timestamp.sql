begin;
-- created_at is timestamptz: now() preserves the instant in every session timezone.
-- timezone('utc',now()) discards the offset and is reinterpreted in the session timezone.
alter table public.open_tickets alter column created_at set default now();
-- Correct only the reported ticket with its verified eight-hour offset.
alter table public.open_tickets disable trigger trg_open_tickets_local_sync_updated_at;
update public.open_tickets
set created_at=created_at+interval '8 hours'
where id='b81fedcc-9a1e-4cb9-b2f2-50cedf090825'
  and date_trunc('milliseconds',created_at)='2026-12-07T06:34:05.137Z'::timestamptz
  and updated_at-created_at=interval '8 hours';
alter table public.open_tickets enable trigger trg_open_tickets_local_sync_updated_at;
notify pgrst,'reload schema';
commit;
