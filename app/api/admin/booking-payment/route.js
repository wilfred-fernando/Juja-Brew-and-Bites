import { requireAdminApi } from '@/lib/server/admin-api';

export async function GET(request) {
  const { admin, response } = await requireAdminApi();
  if (response) return response;
  const bookingId = new URL(request.url).searchParams.get('bookingId');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bookingId || '')) {
    return Response.json({ error: 'Select a booking.' }, { status: 400 });
  }
  const { data, error } = await admin.from('booking_advance_payments')
    .select('order_id, amount, payment_method, order:orders(receipt_number, paid_at, status, refund_amount)')
    .eq('booking_id', bookingId);
  if (error) return Response.json({ error: 'Unable to load advance payment history.' }, { status: 500 });
  const payments = data.sort((a, b) => (b.order?.paid_at || '').localeCompare(a.order?.paid_at || ''));
  return Response.json({ payments }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request) {
  try {
    const { admin, user, response } = await requireAdminApi();
    if (response) return response;
    const body = await request.json().catch(() => null);
    if (body?.action === 'advance_payment') {
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuid.test(body.bookingId || '') || !uuid.test(body.requestId || '') ||
          typeof body.amount !== 'string' || !/^\d{1,10}(\.\d{1,2})?$/.test(body.amount) ||
          Number(body.amount) <= 0 || !['Cash', 'Card', 'QRPH'].includes(body.method)) {
        return Response.json({ error: 'Enter a positive amount and select a payment method.' }, { status: 400 });
      }
      const { data, error } = await admin.rpc('record_booking_advance_payment', {
        p_booking_id: body.bookingId, p_request_id: body.requestId,
        p_amount: body.amount, p_method: body.method, p_actor: user.id,
      });
      if (error) return Response.json({ error: error.message }, { status: 400 });
      return Response.json({ receiptNumber: data });
    }
    if (!body || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.bookingId || '') || !['pending','approved'].includes(body.paymentStatus)) {
      return Response.json({ error: 'Select a booking and Pending or Approved payment.' }, { status: 400 });
    }
    const { data, error } = await admin.rpc('admin_set_booking_payment', {
      p_booking_id: body.bookingId, p_choice: body.paymentStatus, p_actor: user.id,
    });
    if (error) return Response.json({ error: error.message }, { status: 400 });
    return Response.json(data);
  } catch (error) {
    return Response.json({ error: error?.message || 'Unable to save booking payment.' }, { status: 500 });
  }
}
