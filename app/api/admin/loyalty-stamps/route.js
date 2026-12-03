import { requireAdminApi } from "@/lib/server/admin-api";

export const dynamic = "force-dynamic";

export async function GET() {
  const { admin, response } = await requireAdminApi();
  if (response) return response;

  const { data, error } = await admin
    .from("juja_stamp_cards")
    .select("member_id,signature_stamps,drink_stamps");

  if (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }

  const stampsByMember = Object.fromEntries(
    (data || []).map((row) => [
      row.member_id,
      Number(row.signature_stamps || 0) + Number(row.drink_stamps || 0),
    ])
  );

  return Response.json({ stampsByMember }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
