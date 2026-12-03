export const OUTDOOR_EVENT_HOURS = Array.from({ length: 24 }, (_, hour) => hour);

export const OUTDOOR_EVENT_START_HOURS = OUTDOOR_EVENT_HOURS.slice(0, -1);

export function outdoorEventEnd(form) {
  if (!form.dateISO || !OUTDOOR_EVENT_HOURS.includes(form.outdoor_end_hour) ||
    form.outdoor_end_hour <= (form.outdoor_hour ?? 10)) return new Date(NaN);
  const hour = String(form.outdoor_end_hour).padStart(2, "0");
  return new Date(`${form.dateISO}T${hour}:00:00+08:00`);
}

export function outdoorScheduleError(start, end, { allowPast = false, now = new Date() } = {}) {
  if (!Number.isFinite(start.getTime())) return "Select a start date and time.";
  if (!allowPast && start <= now) return "The start date and time must be in the future (Manila time).";
  if (!Number.isFinite(end.getTime())) return "Select an end time later than the start time.";
  if (end <= start) return "The end date and time must be after the start.";
  return "";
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
