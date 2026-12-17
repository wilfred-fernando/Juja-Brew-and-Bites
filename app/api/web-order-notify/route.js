import { sendWebOrderReviewEmail } from "@/lib/email/webOrderReview";

export async function POST(req) {
  try {
    const { order, storeName, adminEmail } = (await req.json()) || {};
    const email = await sendWebOrderReviewEmail(order || {}, { storeName, adminEmail });
    if (!email.sent) {
      return Response.json({ sent: false, error: email.error, publicError: email.publicError }, { status: 503 });
    }
    return Response.json({ sent: true });
  } catch (error) {
    return Response.json({ sent: false, error: error?.message || "Server error" }, { status: 500 });
  }
}
