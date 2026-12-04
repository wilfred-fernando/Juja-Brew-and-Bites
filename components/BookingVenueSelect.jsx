export default function BookingVenueSelect({ value, onChange, disabled, includeAdvanceOrder = false }) {
  return (
    <label className="block text-xs font-semibold text-slate-700">
      {includeAdvanceOrder ? "Calendar" : "Venue"}
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
      >
        <option value="function_room">Function Room</option>
        <option value="outdoor_event">Outdoor Event</option>
        {includeAdvanceOrder && <option value="advance_order">Advance Order</option>}
      </select>
    </label>
  );
}
