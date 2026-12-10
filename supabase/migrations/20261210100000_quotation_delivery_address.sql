begin;

alter table public.advance_order_quotations
  add column delivery_address text
  check (delivery_address is null or (fulfillment = 'Delivery' and char_length(delivery_address) <= 500));

notify pgrst, 'reload schema';
commit;
