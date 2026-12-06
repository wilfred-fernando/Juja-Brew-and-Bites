import { escapeEmailHtml as escape, getEmailConfigStatus, sendNotificationEmail } from "@/lib/email/notifications";
import { serviceSupabase } from "@/lib/push/customerPush";
import { formatDateTime } from "@/lib/dateFormat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!getEmailConfigStatus().ready) {
    return Response.json({ error: "Email is not configured" }, { status: 503 });
  }

  const admin = serviceSupabase();
  const { data, error } = await admin.rpc("claim_booking_advance_order_reminders");
  if (error) {
    console.error("Could not claim advance-order reminders", error.code);
    return Response.json({ error: "Could not claim reminders" }, { status: 503 });
  }

  const results = await Promise.allSettled((data || []).map(async booking => {
    const result = await sendNotificationEmail({
      to: booking.email,
      subject: "Reminder to send your advance order for tomorrow’s booking",
      html: `<p>Hi ${escape(booking.customer_name || "there")},</p>
        <p>We’re looking forward to hosting you tomorrow at JUJA Brew &amp; Bites! Please send us your advance food and drink order today so our team can prepare for your event.</p>
        <p><b>Booking reference</b> ${escape(booking.reference_code || booking.booking_id)}<br>
        <b>Schedule</b> ${escape(formatDateTime(booking.start_at))} – ${escape(formatDateTime(booking.end_at))} (Philippine time)</p>
        <p>Browse our <a href="https://www.jujabrewandbites.com/menu">online menu</a>, then reply to this email or message us on our <a href="https://www.facebook.com/jujabrewandbites">Facebook page</a> with your items, quantities, and booking reference. You can also message us there if you have any questions.</p>
        <p>If you’ve already sent your order, please disregard this email. Thank you!</p>
        <p>See you tomorrow,<br>JUJA Brew &amp; Bites</p>`,
    });
    if (!result.sent) throw new Error("Reminder delivery failed");
    const { error: logError } = await admin.from("booking_advance_order_reminders")
      .update({ sent_at: new Date().toISOString() })
      .eq("booking_id", booking.booking_id).eq("booking_date", booking.booking_date);
    if (logError) throw new Error("Reminder delivery record could not be updated");
  }));
  const sent = results.filter(result => result.status === "fulfilled").length;
  const failed = results.length - sent;
  if (failed) console.error("Advance-order reminders need delivery review", { failed });
  return Response.json({ sent, failed }, { status: failed ? 502 : 200 });
}
