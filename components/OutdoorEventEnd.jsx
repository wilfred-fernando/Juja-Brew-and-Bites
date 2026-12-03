import { OUTDOOR_EVENT_HOURS } from "@/lib/bookings/createManualBooking";

export default function OutdoorEventEnd({ booking, setBooking, inputClass }) {
  const startHour = booking.outdoor_hour ?? 10;
  return (
    <label>
      <span className="mb-1 block text-[10px] font-semibold uppercase tracking-widest text-slate-500">
        End Time (Hourly)
      </span>
      <select
        className={inputClass}
        value={booking.outdoor_end_hour > startHour ? booking.outdoor_end_hour : ""}
        onChange={(event) => {
          const hour = event.target.value;
          setBooking((current) => ({ ...current, outdoor_end_hour: hour === "" ? null : Number(hour) }));
        }}
      >
        <option value="">Select end time</option>
        {OUTDOOR_EVENT_HOURS.filter((hour) => hour > startHour).map((hour) => (
          <option key={hour} value={hour}>{hour % 12 || 12}:00 {hour < 12 ? "AM" : "PM"}</option>
        ))}
      </select>
    </label>
  );
}
