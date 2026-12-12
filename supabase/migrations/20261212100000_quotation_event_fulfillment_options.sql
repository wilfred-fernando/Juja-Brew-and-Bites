begin;

alter table public.advance_order_quotations
  drop constraint advance_order_quotations_fulfillment_check,
  add constraint advance_order_quotations_fulfillment_check
    check (fulfillment in ('Pickup', 'Delivery', 'Dine-in', 'Function room', 'Catering', 'Event Cart', 'Outdoor Event'));

commit;
