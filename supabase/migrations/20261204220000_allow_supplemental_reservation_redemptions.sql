begin;
-- Keep ordinary redemptions unique while supporting an additional credit on a corrected receipt.
alter table public.booking_reservation_vouchers add column if not exists supplemental_redemption boolean not null default false;
alter table public.booking_reservation_vouchers drop constraint if exists booking_reservation_vouchers_redeemed_order_id_key;
create unique index if not exists booking_reservation_vouchers_primary_redemption_key on public.booking_reservation_vouchers(redeemed_order_id) where not supplemental_redemption;
commit;
