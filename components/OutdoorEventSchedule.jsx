export default function OutdoorEventSchedule({ booking, setBooking, inputClass }) {
  return [
    ["outdoor_start", "Starts (Manila time)"],
    ["outdoor_end", "Ends (Manila time)"],
  ].map(([field, label]) => (
    <label key={field}>
      <span className="mb-1 block text-[10px] font-semibold uppercase tracking-widest text-slate-500">{label}</span>
      <input
        type="datetime-local"
        className={inputClass}
        value={booking[field] || ""}
        min={field === "outdoor_end" ? booking.outdoor_start || undefined : undefined}
        onChange={(event) => setBooking((current) => ({ ...current, [field]: event.target.value }))}
      />
    </label>
  ));
}
