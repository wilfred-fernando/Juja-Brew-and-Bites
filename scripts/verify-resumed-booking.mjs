import assert from 'node:assert/strict';
import { bookingsForSavedTicket, savedTicketBookingLocked } from '../lib/bookings/resumedBooking.mjs';
const upcoming=[{id:'today',business_date:'2026-11-17'}];
const saved={id:'yesterday',business_date:'2026-11-16',customer_name:'Saved booking',voucher:{amount:1000}};
assert.deepEqual(bookingsForSavedTicket(upcoming,saved,false),upcoming,'A new ticket cannot see past saved-ticket bookings');
assert.deepEqual(bookingsForSavedTicket(upcoming,saved,true),[saved]);
assert.deepEqual(bookingsForSavedTicket(upcoming,null,true),[],'An invalid/settled saved booking cannot fall back to another booking');
assert.deepEqual(bookingsForSavedTicket(upcoming,upcoming[0],true),[upcoming[0]]);
assert.equal(bookingsForSavedTicket(upcoming,saved,true)[0].voucher.amount,1000);
for (const order_type of [null, 'TAKEOUT', 'VIP Booking']) {
  assert.deepEqual(bookingsForSavedTicket(upcoming, null, savedTicketBookingLocked({ order_type })), upcoming);
}
assert.equal(savedTicketBookingLocked(null), true);
assert.equal(savedTicketBookingLocked({ order_type: 'VIP Booking 00000000-0000-0000-0000-000000000001' }), true);
console.log('PASS: exact resumed booking, past-date isolation, locked-selection safety and reservation-credit preservation.');
