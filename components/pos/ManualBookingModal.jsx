"use client";

import BookingVenueSelect from "@/components/BookingVenueSelect";
import OutdoorEventEnd from "@/components/OutdoorEventEnd";
import BookingCustomerSelector from "@/components/BookingCustomerSelector";

import { useEffect, useMemo, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase/client";
import { packageExtensionPolicyText } from "@/lib/bookings/extensionPolicy";
import { createManualBooking, outdoorEventEnd, outdoorScheduleError, OUTDOOR_EVENT_START_HOURS } from "@/lib/bookings/createManualBooking";

const supabase = getSupabaseClient();
const START_HOURS = Array.from({ length: 14 }, (_, index) => 10 + index);
const MAX_EXTENSION_HOURS = 5;
const BASE_BOOKING_MINUTES = 180;

function manilaDateISO(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function labelHour(hour) {
  const normalized = Number(hour) % 24;
  const suffix = normalized >= 12 ? "PM" : "AM";
  return `${((normalized + 11) % 12) + 1}:00 ${suffix}`;
}

function computeDateTime(dateISO, hour) {
  const [year, month, day] = String(dateISO).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, Number(hour) - 8, 0, 0, 0));
}

function toManilaOffsetISOString(value) {
  const date = value instanceof Date ? value : new Date(value);
  const manila = new Date(date.getTime() + 8 * 3600000);
  const pad = (number) => String(number).padStart(2, "0");
  return `${manila.getUTCFullYear()}-${pad(manila.getUTCMonth() + 1)}-${pad(manila.getUTCDate())}T${pad(manila.getUTCHours())}:${pad(manila.getUTCMinutes())}:00+08:00`;
}

function formatPreview(value) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return "Select a valid date and time";
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(value);
}

function initialForm() {
  return {
    customer_name: "",
    event_type: "",
    guest_count: 1,
    contact_number: "",
    email: "",
    package_id: "",
    extension_hours: 0,
    dateISO: manilaDateISO(),
    hour: 10,
    deposit_amount: 0,
    payment_method: "Cash",
    status: "pending",
  };
}

export default function ManualBookingModal({ open, canBackdate, cashierName, onClose, onCreated, onError, onWarning }) {
  const [venue, setVenue] = useState("function_room");
  const outdoor = venue === "outdoor_event";
  const hourField = outdoor ? "outdoor_hour" : "hour";
  const [form, setForm] = useState(initialForm);
  const [packages, setPackages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [packageLoading, setPackageLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setVenue("function_room");
    setForm(initialForm());
    let active = true;
    setPackageLoading(true);
    supabase
      .from("function_room_packages")
      .select("id, name, rental_fee, capacity")
      .eq("is_active", true)
      .order("id", { ascending: true })
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          onError?.(error.message);
          return;
        }
        const rows = data || [];
        setPackages(rows);
        setForm((current) => ({ ...current, package_id: rows[0]?.id || "" }));
      })
      .finally(() => active && setPackageLoading(false));
    return () => {
      active = false;
    };
  }, [open]);

  const schedule = useMemo(() => {
    const start = computeDateTime(form.dateISO, form[hourField] ?? 10);
    if (outdoor) return { start, end: outdoorEventEnd(form) };
    const end = new Date(start.getTime() + (BASE_BOOKING_MINUTES + Number(form.extension_hours || 0) * 60) * 60000);
    return { start, end };
  }, [outdoor, form, hourField]);

  if (!open) return null;

  async function saveBooking() {
    const required = [
      ["Customer name", form.customer_name],
      ["Event type", form.event_type],
      ["Contact number", form.contact_number],
      ["Email", form.email],
      ...(!outdoor ? [["Package", form.package_id], ["Date", form.dateISO]] : []),
    ];
    const missing = required.find(([, value]) => !String(value || "").trim());
    if (missing) return onError?.(`${missing[0]} is required.`);
    if (outdoor) {
      const error = outdoorScheduleError(schedule.start, schedule.end, { allowPast: canBackdate });
      if (error) return onError?.(error);
    }
    if (!canBackdate && schedule.start <= new Date()) return onError?.("Manual bookings must start in the future.");

    setLoading(true);
    try {
      const payload = {
        user_id: form.customer_account?.user_id || null,
        member_id: form.customer_account?.member_id || null,
        ...(outdoor ? { venue } : {
          package_id: Number(form.package_id),
          business_date: form.dateISO,
          duration_hours: 3,
          extension_hours: Number(form.extension_hours || 0),
        }),
        customer_name: String(form.customer_name).trim(),
        event_type: String(form.event_type).trim(),
        start_at: toManilaOffsetISOString(schedule.start),
        end_at: toManilaOffsetISOString(schedule.end),
        guest_count: Math.max(1, Number(form.guest_count || 1)),
        contact_number: String(form.contact_number).trim(),
        email: String(form.email).trim(),
        deposit_amount: outdoor ? Number(form.deposit_amount || 0) : Math.max(0, Number(form.deposit_amount || 0)),
        payment_status:
          form.payment_method === "Cash"
            ? "cash_pending"
            : form.payment_method === "Waived"
              ? "waived"
              : "submitted",
        payment_method: form.payment_method,
        payment_proof_url: null,
        status: "pending",
        created_via: "pos",
      };
      const result = await createManualBooking(supabase, payload);
      onCreated?.(result.booking);
      onClose?.();
      if (result.emailError) onWarning?.(`Booking saved, but the email notification was not sent: ${result.emailError}`);
    } catch (error) {
      const message = String(error?.message || "Manual booking failed.");
      onError?.(
        !outdoor && (message.includes("overlaps") || message.includes("no_overlap_function_room"))
          ? "This manual booking overlaps an existing booking or its one-hour buffer."
          : message
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[145] flex items-center justify-center bg-slate-950/45 p-3 backdrop-blur-sm" onClick={() => !loading && onClose?.()}>
      <div className="max-h-[calc(100vh-1.5rem)] w-full max-w-2xl overflow-y-auto rounded-2xl border border-rose-100 bg-white p-5 shadow-2xl" onClick={(event) => event.stopPropagation()}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-widest text-[#FC687D]">POS Manual Booking</p>
            <h2 className="text-lg font-black text-slate-800">Create Booking</h2>
            <p className="mt-1 text-xs text-slate-500">Created by {cashierName || "current POS account"}.</p>
          </div>
          <button type="button" disabled={loading} onClick={() => onClose?.()} className="h-9 w-9 rounded-full bg-slate-50 text-sm font-bold text-slate-500 disabled:opacity-50">X</button>
        </div>

        <BookingVenueSelect value={venue} onChange={setVenue} disabled={loading} />
        <div className="mt-4">
<BookingCustomerSelector value={form.customer_account} disabled={loading} onChange={(account) => setForm((current) => ({ ...current, customer_account: account, customer_name: account?.name || current.customer_name, email: account?.email || current.email, contact_number: account?.phone || current.contact_number }))} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Customer Name"><input value={form.customer_name} onChange={(e) => setForm((p) => ({ ...p, customer_name: e.target.value }))} className="field" /></Field>
          <Field label="Event Type"><input value={form.event_type} onChange={(e) => setForm((p) => ({ ...p, event_type: e.target.value }))} placeholder="Birthday, meeting, private event" className="field" /></Field>
          <Field label="Guests"><input type="number" min={1} value={form.guest_count} onChange={(e) => setForm((p) => ({ ...p, guest_count: Number(e.target.value) }))} className="field" /></Field>
          <Field label="Contact Number"><input value={form.contact_number} onChange={(e) => setForm((p) => ({ ...p, contact_number: e.target.value }))} className="field" /></Field>
          <Field label="Email"><input type="email" value={form.email} onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))} className="field" /></Field>
          <Field label="Deposit Amount"><input type="number" min={0} step="0.01" value={form.deposit_amount} onChange={(e) => setForm((p) => ({ ...p, deposit_amount: Number(e.target.value) }))} className="field" /></Field>
          <Field label="Payment Method">
            <select value={form.payment_method} onChange={(e) => setForm((p) => ({ ...p, payment_method: e.target.value }))} className="field">
              <option value="Cash">Cash</option>
              <option value="Card">Card</option>
              <option value="QRPH">QRPH</option>
              <option value="Waived">Waived</option>
            </select>
          </Field>
          {!outdoor && <Field label="Package" wide>
            <select disabled={packageLoading} value={form.package_id} onChange={(e) => setForm((p) => ({ ...p, package_id: Number(e.target.value) }))} className="field">
              <option value="">{packageLoading ? "Loading packages..." : "Select package"}</option>
              {packages.map((item) => <option key={item.id} value={item.id}>{item.name} — ₱{Number(item.rental_fee || 0).toLocaleString("en-PH")}</option>)}
            </select>
          </Field>}
          <Field label={outdoor ? "Booking Date" : "Start Date"}><input type="date" min={canBackdate ? undefined : manilaDateISO()} value={form.dateISO} onChange={(e) => setForm((p) => ({ ...p, dateISO: e.target.value }))} className="field" /></Field>
          <Field label="Start Time (Hourly)"><select value={form[hourField] ?? 10} onChange={(e) => setForm((p) => ({ ...p, [hourField]: Number(e.target.value), ...(outdoor ? { outdoor_end_hour: null } : {}) }))} className="field">{(outdoor ? OUTDOOR_EVENT_START_HOURS : START_HOURS).map((hour) => <option key={hour} value={hour}>{labelHour(hour)}</option>)}</select></Field>
          {outdoor ? <OutdoorEventEnd booking={form} setBooking={setForm} inputClass="field" /> : (
          <Field label="Extension Hours" wide>
            <select value={form.extension_hours} onChange={(e) => setForm((p) => ({ ...p, extension_hours: Number(e.target.value) }))} className="field">
              {Array.from({ length: MAX_EXTENSION_HOURS + 1 }, (_, hours) => <option key={hours} value={hours}>{hours}</option>)}
            </select>
            <span className="mt-1.5 block text-[10px] normal-case leading-relaxed tracking-normal text-amber-700">{packageExtensionPolicyText(form.package_id)}</span>
          </Field>
          )}
          <p className="text-xs text-slate-600">Pending Admin approval.{!outdoor && " The customer receives an email after Admin approves or rejects the booking."}</p>
        </div>

        <div className="mt-4 rounded-xl border border-rose-100 bg-rose-50/50 p-3 text-xs text-slate-600">
          <b>Schedule:</b> {formatPreview(schedule.start)} – {formatPreview(schedule.end)}
        </div>
        <div className="mt-4 flex gap-2">
          <button type="button" disabled={loading} onClick={() => onClose?.()} className="h-11 flex-1 rounded-xl border border-slate-200 bg-white text-xs font-bold uppercase tracking-wider text-slate-500 disabled:opacity-50">Cancel</button>
          <button type="button" disabled={loading || (!outdoor && packageLoading)} onClick={saveBooking} className="h-11 flex-1 rounded-xl bg-[#FC687D] text-xs font-black uppercase tracking-wider text-white disabled:opacity-50">{loading ? "Saving..." : "Create Booking"}</button>
        </div>
        </div>
      </div>
      <style jsx>{`
        :global(.field) { width: 100%; border: 1px solid rgb(226 232 240); border-radius: 0.75rem; background: rgb(248 250 252); padding: 0.7rem 0.75rem; font-size: 0.875rem; color: rgb(30 41 59); }
      `}</style>
    </div>
  );
}

function Field({ label, wide = false, children }) {
  return (
    <label className={wide ? "sm:col-span-2" : ""}>
      <span className="mb-1 block text-[10px] font-semibold uppercase tracking-widest text-slate-500">{label}</span>
      {children}
    </label>
  );
}
