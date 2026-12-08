"use client";

import BookingVenueSelect from "@/components/BookingVenueSelect";
import { Fragment, useEffect, useMemo, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase/client";

const supabase = getSupabaseClient();
const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

function manilaMonthKey() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-01`;
}

function isoDate(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function addUtcDays(date, days) {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function monthGrid(monthKey) {
  const [year, month] = monthKey.split("-").map(Number);
  const monthStart = new Date(Date.UTC(year, month - 1, 1));
  const sundayOffset = monthStart.getUTCDay();
  const gridStart = addUtcDays(monthStart, -sundayOffset);
  const days = Array.from({ length: 42 }, (_, index) => addUtcDays(gridStart, index));
  return {
    year,
    month,
    days,
    startISO: isoDate(days[0]),
    endISO: isoDate(addUtcDays(days[days.length - 1], 1)),
  };
}

function moveMonth(monthKey, delta) {
  const [year, month] = monthKey.split("-").map(Number);
  return isoDate(new Date(Date.UTC(year, month - 1 + delta, 1)));
}

function monthTitle(monthKey) {
  const [year, month] = monthKey.split("-").map(Number);
  return new Intl.DateTimeFormat("en-PH", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, 1))
  );
}

function timeLabel(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

function bookingDateTime(value) {
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function AdvanceOrderItems({ items }) {
  return (
    <details className="mt-3 rounded-lg border border-slate-200 px-3 py-2">
      <summary className="cursor-pointer text-sm font-semibold text-indigo-800">View order</summary>
      {items.length ? (
        <ul className="mt-2 divide-y divide-slate-100">
          {items.map((item, index) => {
            const groups = new Map();
            for (const option of Array.isArray(item.selectedOptions) ? item.selectedOptions : []) {
              if (!option?.name) continue;
              const name = option.groupName || "Options";
              const key = option.groupId ?? name;
              if (!groups.has(key)) groups.set(key, { name, options: [] });
              groups.get(key).options.push(option.name);
            }
            const legacyOptions = Array.isArray(item.options) ? item.options.filter((option) => typeof option === "string") : [];
            const fallback = legacyOptions.join(", ") || item.variantDetails;
            return (
              <li key={index} className="space-y-1 py-2 text-xs text-slate-700">
                <p className="text-sm font-semibold">{item.quantity ?? 1}× {item.name || item.product_name || "Item"}</p>
                {[...groups].map(([key, group]) => <p key={key}><strong>{group.name}</strong> · {group.options.join(", ")}</p>)}
                {!groups.size && fallback && <p><strong>Options</strong> · {fallback}</p>}
                {(item.note || item.instructions) && <p className="whitespace-pre-wrap">{item.note || item.instructions}</p>}
              </li>
            );
          })}
        </ul>
      ) : <p className="mt-2 text-xs text-slate-500">No items recorded.</p>}
    </details>
  );
}

function outdoorTimeLabel(booking, dayISO) {
  const midnight = Date.parse(`${dayISO}T00:00:00+08:00`);
  const start = Date.parse(booking.start_at);
  const end = Date.parse(booking.end_at);
  if (start < midnight && end >= midnight + 86400000) return "All day";
  if (start < midnight) return `Until ${timeLabel(end)}`;
  if (end >= midnight + 86400000) return `From ${timeLabel(start)}`;
  return `${timeLabel(start)}–${timeLabel(end)}`;
}

export default function BookingCalendarModal({ open, onClose, onError, storeId, onAdvanceOrderTicket, quotationsOnly = false }) {
  const [venue, setVenue] = useState("function_room");
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[145] flex items-center justify-center bg-slate-950/45 p-2 backdrop-blur-sm sm:p-4" onClick={onClose}>
      <BookingCalendar venue={quotationsOnly ? "advance_order" : venue} onVenueChange={quotationsOnly ? undefined : setVenue}
        onClose={onClose} onError={onError} storeId={storeId} onAdvanceOrderTicket={onAdvanceOrderTicket} quotationsOnly={quotationsOnly} />
    </div>
  );
}

export function BookingCalendar({ venue, onVenueChange, onClose, onError, outdoorList = false, initialMonthKey, onEditOutdoor, storeId, onAdvanceOrderTicket, quotationsOnly = false, canCloseSlots = false }) {
  const outdoor = venue === "outdoor_event";
  const advance = venue === "advance_order";
  const [updateCount, setUpdateCount] = useState(0);
  const [updating, setUpdating] = useState(false);
  const [actionError, setActionError] = useState("");
  const [ticketAction, setTicketAction] = useState(null);
  const [monthKey, setMonthKey] = useState(() => initialMonthKey || manilaMonthKey());
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const grid = useMemo(() => monthGrid(monthKey), [monthKey]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setBookings([]);
    setLoadError("");
    Promise.all([
      supabase.rpc(outdoor ? "list_outdoor_event_calendar" : advance ? "list_pos_advance_order_calendar" : "list_pos_booking_calendar", {
        ...(advance ? { p_store_id: storeId == null ? null : String(storeId) } : {}),
        p_start_date: grid.startISO,
        p_end_date: grid.endISO,
      }),
      outdoor || advance ? {} : supabase.from("function_room_slot_closures")
        .select("id, business_date, start_at, end_at")
        .gte("business_date", grid.startISO).lt("business_date", grid.endISO),
    ])
      .then(([reservations, closures]) => {
        const error = reservations.error || closures.error;
        if (!active) return;
        if (error) {
          setLoadError(error.message || "Unable to load bookings.");
          onError?.(error.message);
          setBookings([]);
          return;
        }
        const rows = [...(reservations.data || []), ...(closures.data || []).map(row => ({ ...row, status: "closed" }))];
        setBookings(quotationsOnly ? rows.filter((row) => row.source_type === "quotation") : rows);
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [grid.startISO, grid.endISO, outdoor, advance, storeId, updateCount, quotationsOnly]);

  async function setSlotClosed(startAt, reopenId = null) {
    setUpdating(true);
    setActionError("");
    try {
      const { error } = await supabase.rpc("set_function_room_slot_closed", { p_start_at: startAt, p_reopen_id: reopenId });
      if (error) throw error;
      if (startAt) setMonthKey(`${startAt.slice(0, 7)}-01`);
      setUpdateCount(count => count + 1);
    } catch (error) {
      setActionError(error.message || "Unable to update the slot.");
    } finally {
      setUpdating(false);
    }
  }

  const bookingsByDate = useMemo(() => {
    const grouped = new Map();
    bookings.forEach((booking) => {
      const dates = outdoor
        ? grid.days.map(isoDate).filter((day) => {
          const startOfDay = Date.parse(`${day}T00:00:00+08:00`);
          return Date.parse(booking.start_at) < startOfDay + 86400000 && Date.parse(booking.end_at) > startOfDay;
        })
        : [String(booking.business_date || "")];
      for (const key of dates) {
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(booking);
      }
    });
    return grouped;
  }, [bookings, grid.days, outdoor]);

  const stats = useMemo(
    () => {
      const monthPrefix = monthKey.slice(0, 7);
      const uniqueBookings = new Map();
      for (const [day, rows] of bookingsByDate) {
        if (day.startsWith(monthPrefix)) {
          for (const booking of rows) uniqueBookings.set(booking.id, booking);
        }
      }
      const monthBookings = Array.from(uniqueBookings.values());
      return {
        bookings: monthBookings,
        total: monthBookings.filter(booking => booking.status !== "closed").length,
        confirmed: advance
          ? monthBookings.filter((booking) => booking.source_type === "advance_order").length
          : monthBookings.filter((booking) => booking.status === "confirmed").length,
        pending: advance
          ? monthBookings.filter((booking) => booking.source_type === "quotation").length
          : monthBookings.filter((booking) => booking.status === "pending").length,
      };
    },
    [bookingsByDate, monthKey, advance]
  );

  const now = Date.now();
  const upcomingOrders = advance ? stats.bookings.filter((order) => !(Date.parse(order.start_at) < now)) : [];
  const pastOrders = advance ? stats.bookings.filter((order) => Date.parse(order.start_at) < now).reverse() : [];

  async function updateStatus(booking, status) {
    if (status === "deleted" && !window.confirm(`Delete the outdoor booking for ${booking.customer_name}? This removes it from the list and calendar.`)) return;
    if (status === "cancelled" && !window.confirm(`Cancel the outdoor booking for ${booking.customer_name}?`)) return;
    setUpdating(true);
    setActionError("");
    try {
      const { error } = status === "deleted"
        ? await supabase.rpc("delete_outdoor_event_booking", { p_id: booking.id, p_revision: booking.revision })
        : await supabase.rpc("update_outdoor_event_status", {
          p_id: booking.id, p_status: status, p_expected_status: booking.status,
        });
      if (error) throw error;
    } catch (error) {
      setActionError(error.message || "Unable to update the outdoor booking.");
    } finally {
      setUpdating(false);
      setUpdateCount((count) => count + 1);
    }
  }

  async function handleAdvanceOrderTicket(booking) {
    setTicketAction(booking.id);
    setActionError("");
    try {
      await onAdvanceOrderTicket(booking);
    } catch (error) {
      setActionError(error.message || "Unable to open the advance order ticket.");
    } finally {
      setTicketAction(null);
    }
  }

  return (
    <div className={onClose
      ? "flex max-h-[calc(100vh-1rem)] w-full max-w-7xl flex-col overflow-hidden rounded-2xl border border-rose-100 bg-white shadow-2xl sm:max-h-[calc(100vh-2rem)]"
      : "flex max-h-[80vh] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white"}
      onClick={(event) => event.stopPropagation()}>
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-xl font-black text-slate-800">{quotationsOnly ? "Quotations" : outdoorList ? "Outdoor Event Bookings" : advance ? "Advance Order Calendar" : "Booking Calendar"}</h2>
            <p className="mt-1 text-xs text-slate-500">{quotationsOnly ? "Scheduled quotations · Manila time" : advance ? "Scheduled orders and saved quotations · Manila time" : "Pending and confirmed bookings · Manila time"}</p>
          </div>
          {onVenueChange && <BookingVenueSelect value={venue} onChange={onVenueChange} includeAdvanceOrder />}
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setMonthKey(moveMonth(monthKey, -1))} className="h-9 w-9 rounded-xl border border-slate-200 bg-white text-lg text-slate-600" aria-label="Previous month">←</button>
            <button type="button" onClick={() => setMonthKey(manilaMonthKey())} className="h-9 rounded-xl border border-rose-200 bg-rose-50 px-3 text-[10px] font-bold uppercase tracking-wider text-[#FC687D]">Today</button>
            <button type="button" onClick={() => setMonthKey(moveMonth(monthKey, 1))} className="h-9 w-9 rounded-xl border border-slate-200 bg-white text-lg text-slate-600" aria-label="Next month">→</button>
            {onClose && <button type="button" onClick={onClose} className="ml-1 h-9 w-9 rounded-full bg-slate-100 text-xs font-bold text-slate-500" aria-label="Close calendar">X</button>}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <h3 className="text-lg font-black text-slate-800">{monthTitle(monthKey)}</h3>
          <div className="flex flex-wrap gap-2 text-[10px] font-semibold uppercase tracking-wider">
            {!quotationsOnly && <>
            <span className="rounded-full bg-slate-100 px-3 py-1.5 text-slate-600">{advance ? "Orders" : "Bookings"} {stats.total}</span>
            <span className="rounded-full bg-emerald-100 px-3 py-1.5 text-emerald-700">{advance ? "Scheduled orders" : "Confirmed"} {stats.confirmed}</span>
            </>}
            <span className="rounded-full bg-sky-100 px-3 py-1.5 text-sky-700">{advance ? "Quotations" : "Pending"} {stats.pending}</span>
          </div>
        </div>

        {canCloseSlots && !outdoor && !advance && (
          <form className="flex flex-wrap items-end gap-2 border-t border-slate-200 px-4 py-3" onSubmit={event => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            setSlotClosed(`${fields.get("date")}T${fields.get("time")}:00+08:00`);
          }}>
            <label className="grid gap-1 text-xs">Date<input required type="date" name="date" className="rounded border border-slate-300 p-2" /></label>
            <label className="grid gap-1 text-xs">Start time (Philippine time)<input required type="time" name="time" className="rounded border border-slate-300 p-2" /></label>
            <button type="submit" disabled={updating} className="rounded border border-slate-300 px-3 py-2 text-xs font-semibold">Close 3-hour slot</button>
          </form>
        )}
        {(loadError || actionError) && (
          <p role="alert" className="border-b border-red-100 bg-red-50 px-4 py-3 text-sm text-red-800">
            {loadError || actionError}
          </p>
        )}

        <div className="relative min-h-0 flex-1 overflow-auto bg-slate-50 p-3">
          {advance ? (
            <div className="space-y-2">
              {[...upcomingOrders, ...pastOrders].map((booking, index) => (
                <Fragment key={`${booking.source_type}:${booking.id}`}>
                {index === upcomingOrders.length && <h4 className="pt-3 text-sm font-bold text-slate-700">Past orders</h4>}
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-800">{booking.customer_name || "Advance order"} · {booking.event_type}</p>
                      <p className="text-xs text-slate-600">{bookingDateTime(booking.start_at)} · {booking.branch_name || "Branch"}</p>
                      {booking.reference_code && <p className="text-xs text-slate-500">{booking.reference_code}</p>}
                      {booking.total != null && <p className="text-xs text-slate-600">{Number(booking.total).toLocaleString("en-PH", { style: "currency", currency: "PHP" })}</p>}
                      {booking.notes && <p className="mt-1 whitespace-pre-wrap text-xs text-slate-500">{booking.notes}</p>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2 py-1 text-[10px] font-semibold uppercase ${booking.source_type === "quotation" ? "bg-amber-100 text-amber-800" : "bg-indigo-100 text-indigo-800"}`}>
                        {booking.source_type === "quotation" ? "Quotation" : booking.status}
                      </span>
                      <span className={`rounded-full px-2 py-1 text-[10px] font-semibold uppercase ${booking.payment_status === "paid" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>
                        {booking.payment_status === "paid" ? "Paid" : "Pending"}
                      </span>
                      {onAdvanceOrderTicket && (
                        <button type="button" disabled={ticketAction !== null || !storeId || (booking.source_type === "quotation" && !booking.items?.length)}
                          onClick={() => handleAdvanceOrderTicket(booking)}
                          className="rounded-lg border border-indigo-200 px-3 py-1.5 text-xs font-semibold text-indigo-800 disabled:opacity-50">
                          {ticketAction === booking.id ? "Working…" : booking.source_type === "quotation" ? "Create ticket" : "Open order"}
                        </button>
                      )}
                    </div>
                  </div>
                  <AdvanceOrderItems items={Array.isArray(booking.items) ? booking.items : []} />
                </div>
                </Fragment>
              ))}
              {!loading && !loadError && stats.total === 0 && <p className="p-3 text-sm text-slate-500">{quotationsOnly ? "No scheduled quotations this month." : "No advance orders this month."}</p>}
            </div>
          ) : outdoorList ? (
            <div className="space-y-2">
              {stats.bookings.map((booking) => (
                <div key={booking.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-800">{booking.customer_name} · {booking.event_type}</p>
                    <p className="text-xs text-slate-600">
                      {bookingDateTime(booking.start_at)} – {bookingDateTime(booking.end_at)} · {booking.guest_count} guests
                    </p>
                    <p className="break-all text-xs text-slate-600">{[booking.contact_number, booking.email].filter(Boolean).join(" · ")}</p>
                    {booking.deposit_amount != null && (
                      <p className="mt-1 text-xs text-slate-600">
                        {Number(booking.deposit_amount).toLocaleString("en-PH", { style: "currency", currency: "PHP" })}
                        {" · "}{booking.payment_method}
                        {" · "}{booking.payment_status === "approved" ? "Approved" : booking.payment_status === "waived" ? "Waived" : "Payment pending"}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
                    <span className="capitalize text-slate-600">{booking.status}</span>
                    {onEditOutdoor && <button type="button" disabled={updating} className="text-slate-700" onClick={() => onEditOutdoor(booking)}>Edit</button>}
                    <button type="button" disabled={updating} className="text-red-700" onClick={() => updateStatus(booking, "deleted")}>Delete</button>
                    {booking.status === "pending" && <button type="button" disabled={updating} className="text-emerald-800" onClick={() => updateStatus(booking, "confirmed")}>Confirm</button>}
                    <button type="button" disabled={updating} className="text-red-700" onClick={() => updateStatus(booking, "cancelled")}>Cancel</button>
                  </div>
                </div>
              ))}
              {!loading && !loadError && stats.total === 0 && <p className="p-3 text-sm text-slate-500">No outdoor bookings this month.</p>}
            </div>
          ) : (
            <div className="min-w-[980px] overflow-hidden rounded-xl border border-slate-200 bg-white">
              <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-100">
                {WEEKDAYS.map((day) => <div key={day} className="border-l border-slate-200 px-2 py-2 text-center text-[10px] font-bold tracking-widest text-slate-500 first:border-l-0">{day}</div>)}
              </div>
              <div className="grid grid-cols-7">
                {grid.days.map((day) => {
                  const dayISO = isoDate(day);
                  const rows = bookingsByDate.get(dayISO) || [];
                  const currentMonth = day.getUTCMonth() + 1 === grid.month;
                  return (
                    <div key={dayISO} className={`min-h-32 border-b border-l border-slate-200 p-2 first:border-l-0 ${currentMonth ? "bg-white" : "bg-slate-50/80"}`}>
                      <div className={`mb-2 text-xs font-bold ${currentMonth ? "text-slate-700" : "text-slate-300"}`}>{day.getUTCDate()}</div>
                      <div className="space-y-1.5">
                        {rows.map((booking) => (
                          booking.status === "closed" ? (
                            <div key={booking.id} className="rounded-lg border border-slate-300 bg-slate-100 p-2 text-[10px] text-slate-700">
                              <p className="font-bold">CLOSED</p>
                              <p>{timeLabel(booking.start_at)}–{timeLabel(booking.end_at)}</p>
                              {canCloseSlots && <button type="button" disabled={updating} className="mt-1 underline" onClick={() => setSlotClosed(null, booking.id)}>Reopen slot</button>}
                            </div>
                          ) : <div key={booking.id} className={`rounded-lg border p-2 ${booking.status === "confirmed" ? "border-emerald-200 bg-emerald-50" : "border-sky-200 bg-sky-50"}`}>
                            <div className="flex items-start justify-between gap-1">
                              <p className="truncate text-[10px] font-bold text-slate-800">{booking.customer_name || "Unnamed customer"}</p>
                              <span className={`shrink-0 rounded px-1 py-0.5 text-[7px] font-bold uppercase ${booking.status === "confirmed" ? "bg-emerald-200 text-emerald-800" : "bg-sky-200 text-sky-800"}`}>{booking.status}</span>
                            </div>
                            <p className="mt-1 text-[9px] font-semibold text-slate-600">{outdoor ? outdoorTimeLabel(booking, dayISO) : `${timeLabel(booking.start_at)}–${timeLabel(booking.end_at)}`}</p>
                            <p className="mt-0.5 truncate text-[9px] text-slate-500">{!outdoor && `${booking.package_name} · `}{booking.guest_count || 0} guests</p>
                            <p className="mt-0.5 truncate text-[8px] text-slate-400">{booking.event_type || "Event"}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {loading ? <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-white/40"><div className="h-9 w-9 animate-spin rounded-full border-4 border-rose-100 border-t-[#FC687D]" /></div> : null}
        </div>
    </div>
  );
}
