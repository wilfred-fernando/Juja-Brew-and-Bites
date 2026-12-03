export function outdoorEventSchedule(form) {
  return {
    start: new Date(`${form.outdoor_start || ""}:00+08:00`),
    end: new Date(`${form.outdoor_end || ""}:00+08:00`),
  };
}

export async function createManualBooking(supabase, payload) {
  if (payload.venue === "outdoor_event") {
    const { data: id, error } = await supabase.rpc("create_outdoor_event_booking_details", {
      p_booking: payload,
    });
    if (error) throw new Error(error.message);
    return { booking: { id, venue: payload.venue } };
  }

  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session?.access_token) throw new Error("Please sign in again before creating a booking.");
  const response = await fetch("/api/bookings/manual", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Manual booking failed.");
  return result;
}
