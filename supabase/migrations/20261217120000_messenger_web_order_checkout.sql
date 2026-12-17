begin;

create table public.messenger_order_drafts (
  page_id text not null,
  psid text not null references public.messenger_contacts(psid) on delete cascade,
  version uuid not null,
  step text not null check (step in ('offer','branch','fulfillment','address','contact','cart','review','proof','completed')),
  details jsonb not null default '{}',
  expires_at timestamptz not null,
  primary key (page_id, psid)
);
alter table public.messenger_order_drafts enable row level security;
revoke all on public.messenger_order_drafts from public, anon, authenticated;
grant select, insert, update, delete on public.messenger_order_drafts to service_role;

select cron.schedule('clear-expired-messenger-order-drafts', '*/15 * * * *',
  $$delete from public.messenger_order_drafts where expires_at <= now()$$);

create function public.submit_messenger_web_order(p_page_id text, p_psid text, p_version uuid, p_proof_url text)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  draft public.messenger_order_drafts;
  detail jsonb;
  saved public.web_orders;
  branch uuid;
  fulfillment text;
  amount numeric;
begin
  select * into draft from public.messenger_order_drafts
    where page_id = p_page_id and psid = p_psid for update;
  if not found or draft.version is distinct from p_version or draft.expires_at <= now() then
    raise exception using errcode = '22023', message = 'Order checkout expired or changed.';
  end if;
  detail := draft.details;
  if draft.step = 'completed' then
    return jsonb_build_object('id', detail->>'orderId', 'created', false);
  end if;
  if draft.step <> 'proof' or p_proof_url is null or p_proof_url !~ '^https://' then
    raise exception using errcode = '22023', message = 'A confirmed order and QRPH screenshot are required.';
  end if;
  branch := (detail->>'storeId')::uuid;
  fulfillment := detail->>'fulfillment';
  amount := (detail->>'total')::numeric;
  if not exists (select 1 from public.stores where id = branch and is_active and is_test is not true)
     or coalesce(amount, 0) <= 0 or jsonb_array_length(detail->'items') < 1
     or coalesce(fulfillment, '') not in ('TAKEOUT','DINEIN','DELIVERY')
     or (fulfillment = 'DELIVERY' and coalesce(detail->>'address','') = '') then
    raise exception using errcode = '22023', message = 'Confirmed order details are incomplete.';
  end if;

  insert into public.web_orders (branch_id, store_id, customer_name, customer_contact,
    order_source, order_status, status, items, subtotal, total, dining_option, fulfillment_type,
    schedule_label, delivery_address, payment_method, payment_status, payment_proof_url,
    client_idempotency_key, source_metadata)
  values (branch::text, branch, detail->>'name', detail->>'phone', 'web', 'pending', 'pending',
    detail->'items', amount, amount, 'ONLINE: ' || case when fulfillment = 'DINEIN' then 'DINE-IN' else fulfillment end, fulfillment,
    'ASAP', coalesce(detail->>'address',''), 'QRPH', 'submitted', p_proof_url,
    'messenger:' || p_version::text, '{"channel":"messenger"}'::jsonb)
  returning * into saved;

  update public.messenger_order_drafts set step = 'completed', details = jsonb_build_object('orderId', saved.id)
    where page_id = p_page_id and psid = p_psid;
  return jsonb_build_object('id', saved.id, 'created', true, 'order', to_jsonb(saved));
end $$;

revoke all on function public.submit_messenger_web_order(text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.submit_messenger_web_order(text,text,uuid,text) to service_role;
notify pgrst, 'reload schema';
commit;
