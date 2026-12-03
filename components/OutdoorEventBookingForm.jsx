import { useRef, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase/client";

const inputClass = "mt-1 block w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal";

export default function OutdoorEventBookingForm({ onCreated, onBusyChange }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const savingRef = useRef(false);

  async function submit(event) {
    event.preventDefault();
    if (savingRef.current) return;
    const form = new FormData(event.currentTarget);
    const start = new Date(`${form.get("start_at")}:00+08:00`);
    const end = new Date(`${form.get("end_at")}:00+08:00`);
    if (!(start > new Date() && end > start)) {
      setError("Choose a future start and a later end time.");
      return;
    }

    savingRef.current = true;
    setSaving(true);
    onBusyChange(true);
    setError("");
    try {
      const { error: saveError } = await getSupabaseClient().rpc("create_outdoor_event_booking", {
        p_customer_name: form.get("customer_name"),
        p_event_type: form.get("event_type"),
        p_contact_number: form.get("contact_number"),
        p_guest_count: Number(form.get("guest_count")),
        p_start_at: start.toISOString(),
        p_end_at: end.toISOString(),
      });
      if (saveError) throw saveError;
      onCreated(String(form.get("start_at")).slice(0, 7) + "-01");
    } catch (saveError) {
      setError(saveError.message || "Unable to save the outdoor event booking.");
    } finally {
      savingRef.current = false;
      setSaving(false);
      onBusyChange(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-4 space-y-3">
      <fieldset disabled={saving} className="grid gap-3 text-xs font-semibold text-slate-700 sm:grid-cols-2">
        <label>Customer name<input required name="customer_name" maxLength={150} className={inputClass} /></label>
        <label>Event type<input required name="event_type" maxLength={150} className={inputClass} /></label>
        <label>Contact number<input required name="contact_number" type="tel" maxLength={50} className={inputClass} /></label>
        <label>Guests<input required name="guest_count" type="number" min={1} max={2147483647} defaultValue={1} className={inputClass} /></label>
        <label>Starts (Manila time)<input required name="start_at" type="datetime-local" className={inputClass} /></label>
        <label>Ends (Manila time)<input required name="end_at" type="datetime-local" className={inputClass} /></label>
      </fieldset>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button type="submit" disabled={saving} className="rounded-xl bg-[#0b6942] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
        {saving ? "Saving…" : "Save outdoor booking"}
      </button>
    </form>
  );
}
