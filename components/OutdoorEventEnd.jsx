import { OUTDOOR_EVENT_HOURS } from "@/lib/bookings/createManualBooking";

const MINUTES = Array.from({ length: 60 }, (_, minute) => String(minute).padStart(2, "0"));
const labelClass = "mb-1 block text-[10px] font-semibold uppercase tracking-widest text-slate-500";

export default function OutdoorEventEnd({ booking, setBooking, inputClass }) {
  return (
    <>
      <label>
        <span className={labelClass}>End Date</span>
        <input
          type="date"
          className={inputClass}
          value={booking.outdoor_end_date ?? booking.dateISO}
          min={booking.dateISO}
          onChange={(event) => setBooking((current) => ({ ...current, outdoor_end_date: event.target.value }))}
        />
      </label>
      <fieldset className="min-w-0">
        <legend className={labelClass}>End Time</legend>
        <div className="grid grid-cols-2 gap-2">
          <select
            aria-label="End hour"
            className={inputClass}
            value={booking.outdoor_end_hour ?? ""}
            onChange={(event) => {
              const hour = event.target.value;
              setBooking((current) => ({ ...current, outdoor_end_hour: hour === "" ? null : Number(hour) }));
            }}
          >
            <option value="">Hour</option>
            {OUTDOOR_EVENT_HOURS.map((hour) => (
              <option key={hour} value={hour}>{hour % 12 || 12} {hour < 12 ? "AM" : "PM"}</option>
            ))}
          </select>
          <select
            aria-label="End minutes"
            className={inputClass}
            value={booking.outdoor_end_minute ?? "00"}
            onChange={(event) => setBooking((current) => ({ ...current, outdoor_end_minute: event.target.value }))}
          >
            {MINUTES.map((minute) => <option key={minute} value={minute}>{minute}</option>)}
          </select>
        </div>
      </fieldset>
    </>
  );
}
