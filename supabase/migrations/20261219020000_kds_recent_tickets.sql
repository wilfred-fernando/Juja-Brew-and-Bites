-- Multi-status kitchen feeds need newest-first ordering across statuses.
-- Run outside a transaction to keep ticket writes available.
create index concurrently if not exists kds_tickets_store_recent_idx
  on public.kds_tickets (store_id, created_at desc);
