import { escapeEmailHtml as e, notificationRecipient, sendNotificationEmail } from '@/lib/email/notifications';
import { formatDateTime } from '@/lib/dateFormat';

export function cashierBookingAdminHtml(booking) {
  const source = booking.created_via === "messenger" ? "Messenger" : "Cashier";
  return `<h2>${source} booking awaiting approval</h2>
    <p>Review this booking before confirming it to the customer.</p>
    <p>Booking: ${e(booking.reference_code || booking.id)}</p>
    <p>Customer: ${e(booking.customer_name)}</p>
    <p>Schedule: ${e(formatDateTime(booking.start_at))} – ${e(formatDateTime(booking.end_at))}</p>
    <p>Package: ${e(booking.package_id)}</p>
    <p>Reservation fee: PHP ${e(booking.deposit_amount)} / ${e(booking.payment_method)}</p>
    <p>Created by: ${e(booking.created_by_name || source)}</p>
    <p><a href="https://admin.jujabrewandbites.com/admin/bookings">Review booking</a></p>`;
}

export function sendBookingReviewEmail(booking) {
  const source = booking.created_via === "messenger" ? "Messenger" : "Cashier";
  return sendNotificationEmail({
    to: notificationRecipient(),
    subject: `${source} Booking Awaiting Approval - ${booking.customer_name || booking.reference_code}`,
    html: cashierBookingAdminHtml(booking),
  });
}

export async function notifyMessengerBookingAdmin(admin, bookingId) {
  try {
    // Claim before sending so concurrent or repeated Messenger submissions send one notice.
    const claimedAt = new Date().toISOString();
    const { data: booking, error } = await admin.from("function_room_bookings")
      .update({ messenger_review_email_claimed_at: claimedAt })
      .eq("id", bookingId).eq("created_via", "messenger").eq("status", "pending")
      .is("messenger_review_email_claimed_at", null)
      .select("id, created_via, created_by_name, reference_code, customer_name, start_at, end_at, package_id, deposit_amount, payment_method")
      .maybeSingle();
    if (error) throw error;
    if (!booking) return;
    const email = await sendBookingReviewEmail(booking);
    if (!email.sent) {
      // The mailer returned before sending, so another submit tap can safely retry.
      const { error: releaseError } = await admin.from("function_room_bookings")
        .update({ messenger_review_email_claimed_at: null }).eq("id", bookingId)
        .eq("messenger_review_email_claimed_at", claimedAt);
      if (releaseError) throw releaseError;
      console.error("Messenger booking review email unavailable", { bookingId, reason: email.publicError });
    }
  } catch {
    // SMTP errors can occur after acceptance. Preserve the claim to avoid duplicate mail.
    console.error("Messenger booking review email failed", { bookingId });
  }
}

export function bookingRejectedHtml(booking) {
  return `<h2>Function Room Booking Not Approved</h2>
    <p>Hello ${e(booking.customer_name)},</p>
    <p>Your booking request ${e(booking.reference_code || booking.id)} for ${e(formatDateTime(booking.start_at))} was not approved and has been cancelled.</p>
    <p>Please contact JUJA Brew &amp; Bites for assistance or an alternative schedule.</p>`;
}
