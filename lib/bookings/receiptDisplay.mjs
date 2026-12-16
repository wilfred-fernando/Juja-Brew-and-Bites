export function reservationBookingName(receipt) {
  if (receipt?.source_metadata?.transaction_kind !== 'booking_reservation_fee') return '';
  return String(receipt.customer_name || receipt.source_metadata.reservation_booking_name || '').trim();
}

export function reservationReceiptNet(receipt) {
  const excess = Number(receipt?.source_metadata?.reservation_excess_refund || 0);
  if (excess > 0) {
    const collected = Number(receipt.total_collected ?? receipt.net_amount ?? receipt.total ?? 0);
    return collected - Number(receipt.refund_amount ?? excess);
  }
  return Number(receipt?.net_sales ?? receipt?.total_collected ?? receipt?.net_amount ?? receipt?.total ?? 0);
}

export function reservationReceiptItems(receipt, items) {
  const name = reservationBookingName(receipt);
  return items.map(item => {
    const metadata = item.source_metadata || item.raw?.source_metadata || {};
    const original = metadata.reservation_original_line_net;
    let display = item;
    // Reservation credit reduces recognized sales, not the customer's item price.
    // Rebuild display fields from the original amounts so repeated normalization
    // never adds the credit twice. Keep genuine item discounts unchanged.
    if (original !== null && original !== undefined && original !== '' && Number.isFinite(Number(original))) {
      const net = Number(original);
      const quantity = Number(item.quantity || item.qty || 1);
      const discount = Number(item.discountAmount ?? item.discount_amount ?? 0);
      const gross = Math.round((net + discount) * 100) / 100;
      const unit = quantity > 0 ? gross / quantity : gross;
      display = { ...item, unitPrice: unit, unit_price: unit, price: unit,
        gross_sales: gross, gross_amount: gross, line_gross: gross,
        net_sales: net, net_amount: net, line_total: net,
        discountAmount: discount, discount_amount: discount };
    }
    return name ? { ...display, instructions: 'Booking ' + name } : display;
  });
}
