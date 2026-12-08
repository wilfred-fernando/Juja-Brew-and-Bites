"use client";

import { useEffect, useMemo, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase/client";
import { formatDate, formatDateTime } from "@/lib/dateFormat";
import { uploadProofFile } from "@/lib/storage/uploadProof";
import { getLocalSnapshot, isLocalSnapshotFresh, setLocalSnapshot } from "@/lib/localData";
import { loadFunctionRoomClosures, visibleBookingHours } from "@/lib/bookings/slots.mjs";
import { packageExtensionPolicyText } from "@/lib/bookings/extensionPolicy";
import { DECEMBER_BOOKING_POLICY, isDecemberBooking, rescheduleMinimumDays, canRescheduleBooking } from "@/lib/bookings/decemberPolicy.mjs";

const supabase = getSupabaseClient();

/* =======================
 Business Rules / Config
======================= */
const OPERATING_START_HOUR = 10; // 10AM
const BUFFER_HOURS = 1; // 1 hour buffer before & after
const MIN_ADVANCE_HOURS = 3; // must be at least 3 hours in advance
const RESCHEDULE_MIN_DAYS = 2; // update/reschedule allowed only if >= 2 days before start

// Customer and public bookings use three-hour slots adjusted around reservations.
const BASE_BOOKING_MINUTES = 3 * 60;

const DEPOSIT_AMOUNT = 1000;
const PAYMENT_HOLD_HOURS = 24;
const QR_IMAGE_PATH = "/payment-qr/qrph_pasong-tamo.jpg";
const ADMIN_EMAIL = "jujabrewandbites@gmail.com";
const EXPIRED_BOOKING_STATUS = "expired";
const CUSTOMER_READ_ONLY_BOOKING_STATUSES = new Set([
  "expired",
  "cancelled",
  "canceled",
  "rejected",
  "cancelled_gc",
  "cancellation_requested",
]);

function DecemberBookingPolicyNote({ date }) {
  if (!isDecemberBooking(date)) return null;
  return (
    <div role="note" className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 text-xs leading-relaxed text-amber-900">
      <b>December booking policy</b>
      <p className="mt-1">{DECEMBER_BOOKING_POLICY}</p>
    </div>
  );
}

function isCustomerBookingReadOnly(booking) {
  return CUSTOMER_READ_ONLY_BOOKING_STATUSES.has(
    String(booking?.status || "").trim().toLowerCase()
  );
}

/* =====================================================
 Cleaner: Strip citations + OneDrive/SharePoint URLs
===================================================== */
function stripCitationsAndLinks(text = "") {
  return String(text || "")
    .replace(/\[\d+\]\((https?:\/\/[^)]+)\)/g, "")
    .replace(
      /https?:\/\/(?:1drv\.ms|onedrive\.live\.com|my\.sharepoint\.com|[^/\s]+sharepoint\.com)\S*/gi,
      ""
    )
    .replace(/\s{2,}/g, " ")
    .trim();
}

function normalizeRpcRow(result, fallback = {}) {
  const row = Array.isArray(result) ? result[0] : result;
  return { ...fallback, ...(row || {}) };
}

function isExpiredPaymentHold(booking, now = new Date()) {
  const status = String(booking?.status || "").toLowerCase();
  const paymentStatus = String(booking?.payment_status || "").toLowerCase();
  const hasProof = Boolean(booking?.payment_proof_url);

  if (status !== "pending" || paymentStatus !== "waiting_for_payment" || hasProof) {
    return false;
  }

  const createdAt = new Date(booking?.created_at || 0);
  if (Number.isNaN(createdAt.getTime())) return false;

  return now.getTime() - createdAt.getTime() >= PAYMENT_HOLD_HOURS * 3600000;
}

function withExpiredBookingStatus(booking, now = new Date()) {
  if (!booking) return booking;
  if (booking.status === EXPIRED_BOOKING_STATUS || isExpiredPaymentHold(booking, now)) {
    return { ...booking, status: EXPIRED_BOOKING_STATUS };
  }
  return booking;
}

function shouldBlockBookingSlot(booking, now = new Date()) {
  const status = String(booking?.status || "").toLowerCase();
  if (!["pending", "confirmed", "cancellation_requested"].includes(status)) return false;
  return !isExpiredPaymentHold(booking, now);
}

function bookingUpdateSnapshot(booking = {}, packageName = "") {
  return {
    business_date: booking.business_date || null,
    start_at: booking.start_at || null,
    end_at: booking.end_at || null,
    package_id: booking.package_id == null ? null : Number(booking.package_id),
    package_name: packageName || `Package ${booking.package_id || "-"}`,
    customer_name: booking.customer_name || "",
    guest_count: booking.guest_count == null ? null : Number(booking.guest_count),
    event_type: booking.event_type || "",
    contact_number: booking.contact_number || "",
    email: booking.email || "",
  };
}

/* =====================================================
 PACKAGE POLICIES (1–6)
===================================================== */
const PACKAGE_POLICIES = {
  1: {
    id: 1,
    name: "Package 1",
    rental_fee: 3000,
    capacity: 15,
    room_usage: {
      capacity:
        "Capacity: up to 15 Guests (children aged 4 years and below are not counted in the headcount).",
      additional_guests:
        "Additional guests: ₱300 worth of food & drinks per person (maximum of 3 additional guests).",
      rental_duration: "Rental duration: 3 hours.",
    },
    rental_fees_inclusions: {
      rental_fee: "Standard rental fee: ₱3,000 for 3 hours.",
      package_includes: [
        "₱2,500 worth of food & drinks (customizable selection).",
        "Use of entertainment amenities: Videoke, YouTube & Netflix.",
        "Fully air-conditioned private room.",
        "High-speed WiFi access.",
      ],
      consumable_amount: 2500,
      room_rental_only: false,
    },
    food_beverages: {
      policy: "Outside food and beverages are subject to corkage fees:",
      corkage: [
        "Alcoholic & Non-alcoholic drinks: ₱250",
        "Cakes: FREE",
        "Other food items: ₱200 per dish",
      ],
      notes: "Customized menus and special requests must be arranged in advance.",
    },
  },
  2: {
    id: 2,
    name: "Package 2",
    rental_fee: 7000,
    capacity: 30,
    room_usage: {
      capacity:
        "Capacity: up to 30 Guests (children aged 4 years and below are not counted in the headcount).",
      additional_guests:
        "Additional guests: ₱300 worth of food & drinks per person (maximum of 3 additional guests).",
      rental_duration: "Rental duration: 3 hours.",
    },
    rental_fees_inclusions: {
      rental_fee: "Standard rental fee: ₱7,000 for 3 hours.",
      package_includes: [
        "₱5,500 worth of food & drinks (customizable selection).",
        "Use of entertainment amenities: Videoke, YouTube & Netflix.",
        "Fully air-conditioned private room.",
        "High-speed WiFi access.",
      ],
      consumable_amount: 5500,
      room_rental_only: false,
    },
    food_beverages: {
      policy: "Outside food and beverages are subject to corkage fees:",
      corkage: [
        "Alcoholic & Non-alcoholic drinks: ₱500",
        "Cakes: FREE",
        "Other food items: ₱200 per dish",
      ],
      notes: "Customized menus and special requests must be arranged in advance.",
    },
  },
  3: {
    id: 3,
    name: "Package 3",
    rental_fee: 15000,
    capacity: 60,
    room_usage: {
      capacity:
        "Capacity: up to 60 Guests (children aged 4 years and below are not counted in the headcount).",
      additional_guests:
        "Additional guests: ₱300 worth of food & drinks per person (maximum of 3 additional guests).",
      rental_duration: "Rental duration: 3 hours.",
    },
    rental_fees_inclusions: {
      rental_fee: "Standard rental fee: ₱15,000 for 3 hours.",
      package_includes: [
        "₱12,000 worth of food & drinks (customizable selection).",
        "The entire store will be exclusively reserved for your event during the booking.",
        "Use of entertainment amenities: Videoke, YouTube & Netflix.",
        "Fully air-conditioned private room.",
        "High-speed WiFi access.",
      ],
      consumable_amount: 12000,
      room_rental_only: false,
    },
    food_beverages: {
      policy: "Outside food and beverages are subject to corkage fees:",
      corkage: [
        "Alcoholic & Non-alcoholic drinks: ₱1,000",
        "Cakes: FREE",
        "Other food items: ₱200 per dish",
      ],
      notes: "Customized menus and special requests must be arranged in advance.",
    },
  },
  4: {
    id: 4,
    name: "Package 4",
    rental_fee: 2500,
    capacity: 15,
    room_usage: {
      capacity:
        "Capacity: up to 15 Guests (children aged 4 years and below are not counted in the headcount).",
      additional_guests:
        "Additional guests: ₱150 per person (maximum of 3 additional guests).",
      rental_duration: "Rental duration: 3 hours.",
    },
    rental_fees_inclusions: {
      rental_fee: "Standard rental fee: ₱2,500 for 3 hours.",
      package_includes: [
        "Inclusive of corkage for food and drinks.",
        "Use of entertainment amenities: Videoke, YouTube & Netflix.",
        "Fully air-conditioned private room.",
        "High-speed WiFi access.",
      ],
      consumable_amount: null,
      room_rental_only: true,
    },
    food_beverages: {
      policy: "Outside food and beverages are allowed.",
      corkage: [],
      notes: "Additional setup time must be requested during booking (if needed).",
    },
  },
  5: {
    id: 5,
    name: "Package 5",
    rental_fee: 3500,
    capacity: 30,
    room_usage: {
      capacity:
        "Capacity: up to 30 Guests (children aged 4 years and below are not counted in the headcount).",
      additional_guests:
        "Additional guests: ₱150 per person (maximum of 3 additional guests).",
      rental_duration: "Rental duration: 3 hours.",
    },
    rental_fees_inclusions: {
      rental_fee: "Standard rental fee: ₱3,500 for 3 hours.",
      package_includes: [
        "Inclusive of corkage for food and drinks.",
        "Use of entertainment amenities: Videoke, YouTube & Netflix.",
        "Fully air-conditioned private room.",
        "High-speed WiFi access.",
      ],
      consumable_amount: null,
      room_rental_only: true,
    },
    food_beverages: {
      policy: "Outside food and beverages are allowed.",
      corkage: [],
      notes: "Additional setup time must be requested during booking (if needed).",
    },
  },
  6: {
    id: 6,
    name: "Package 6",
    rental_fee: 8000,
    capacity: 60,
    room_usage: {
      capacity:
        "Capacity: up to 60 Guests (children aged 4 years and below are not counted in the headcount).",
      additional_guests: "Additional guests: FREE.",
      rental_duration: "Rental duration: 3 hours.",
    },
    rental_fees_inclusions: {
      rental_fee: "Standard rental fee: ₱8,000 for 3 hours.",
      package_includes: [
        "Inclusive of corkage for food and drinks.",
        "The entire store will be exclusively reserved for your event during the booking.",
        "Use of entertainment amenities: Videoke, YouTube & Netflix.",
        "Fully air-conditioned private room.",
        "High-speed WiFi access.",
      ],
      consumable_amount: null,
      room_rental_only: true,
    },
    food_beverages: {
      policy: "Outside food and beverages are allowed.",
      corkage: [],
      notes: "Additional setup time must be requested during booking (if needed).",
    },
  },
};

/* =======================
 Helpers
======================= */
function formatPeso(n) {
  return `₱${Number(n).toLocaleString()}`;
}
function toISODate(d) {
  return d.toISOString().split("T")[0];
}
function buildSlotHours(dateISO, bookings) {
  return visibleBookingHours(dateISO, bookings);
}
function labelHour(h) {
  const dayOffset = h >= 24 ? " (+1)" : "";
  const hh = Math.floor(h) % 24;
  const minutes = Math.round((h % 1) * 60);
  const ampm = hh >= 12 ? "PM" : "AM";
  const disp = ((hh + 11) % 12) + 1;
  return `${disp}:${String(minutes).padStart(2, "0")} ${ampm}${dayOffset}`;
}
function labelBookingSlot(_dateISO, hour) {
  const compactHour = (value) => labelHour(value).replace(":00", "").replace(" (+1)", "");
  return `${compactHour(hour)} - ${compactHour(hour + 3)}`;
}
function bookingDurationMinutes() {
  return BASE_BOOKING_MINUTES;
}
function computeDateTime(businessDateISO, hourLike) {
  const [year, month, day] = String(businessDateISO).split("-").map(Number);
  const h = hourLike % 24;
  const dayAdd = hourLike >= 24 ? 1 : 0;
  const manilaOffsetHours = 8;
  return new Date(Date.UTC(year, month - 1, day + dayAdd, Math.floor(h) - manilaOffsetHours, Math.round((h % 1) * 60), 0, 0));
}
function toManilaOffsetISOString(value) {
  const date = value instanceof Date ? value : new Date(value);
  const manila = new Date(date.getTime() + 8 * 3600000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${manila.getUTCFullYear()}-${pad(manila.getUTCMonth() + 1)}-${pad(manila.getUTCDate())}T${pad(manila.getUTCHours())}:${pad(manila.getUTCMinutes())}:00+08:00`;
}
function formatManilaDateTime(value) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(new Date(value))
    .replace(",", "");
}
function canChangeBooking(startAtISO) {
  const now = new Date();
  const start = new Date(startAtISO);
  const diffDays = (start.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
  return diffDays >= RESCHEDULE_MIN_DAYS;
}
function reasonToLabel(reason) {
  if (reason === "available") return "Available";
  if (reason === "booked") return "Booked";
  if (reason === "buffer") return "Buffer";
  if (reason === "too-soon") return "Too soon (3-hour rule)";
  if (reason === "closed-hours") return "Closed";
  return "Closed";
}

function availabilityStatusClass(slot) {
  if (slot.available) return "text-green-600";
  if (slot.reason === "booked") return "text-red-700";
  if (slot.reason === "buffer") return "text-yellow-700";
  return "text-slate-500";
}

function availabilityCardClass(slot) {
  if (slot.available) return "bg-white border-slate-200 hover:bg-slate-50";
  if (slot.reason === "booked") return "bg-red-50 border-red-300 text-red-900 cursor-not-allowed";
  if (slot.reason === "buffer") return "bg-yellow-50 border-yellow-300 text-yellow-900 cursor-not-allowed";
  return "bg-slate-50 border-slate-200 opacity-70 cursor-not-allowed";
}

export function BookingAvailabilityOnly({
  initialDateISO,
  onSelectSlot,
}) {
  const [dateISO, setDateISO] = useState(
    initialDateISO || toISODate(new Date())
  );
  const [bookings, setBookings] = useState([]);
  const [loadingBookings, setLoadingBookings] = useState(false);
  const [notice, setNotice] = useState(null);

  const slotHours = useMemo(() => buildSlotHours(dateISO, bookings), [dateISO, bookings]);

  useEffect(() => {
    async function fetchBookingsForDate() {
      setLoadingBookings(true);
      setNotice(null);

      const dayStart = computeDateTime(dateISO, OPERATING_START_HOUR);
      const dayEnd = computeDateTime(dateISO, 26);

      const queryStart = new Date(dayStart.getTime() - BUFFER_HOURS * 3600000).toISOString();
      const queryEnd = new Date(dayEnd.getTime() + BUFFER_HOURS * 3600000).toISOString();

      const [reservations, closures] = await Promise.all([
        supabase
        .from("function_room_bookings")
        .select("id, start_at, end_at, status, created_at, payment_status, payment_proof_url")
        .in("status", ["pending", "confirmed", "cancellation_requested"])
        .lt("start_at", queryEnd)
        .gt("end_at", queryStart)
        .order("start_at", { ascending: true }),
        loadFunctionRoomClosures(supabase, queryStart, queryEnd),
      ]);
      const error = reservations.error || closures.error;
      const data = [...(reservations.data || []), ...(closures.data || []).map(row => ({ ...row, status: "closed" }))];

      if (error) {
        setNotice(error.message);
        setBookings([]);
      } else {
        setBookings(data || []);
      }
      setLoadingBookings(false);
    }

    fetchBookingsForDate();
  }, [dateISO]);

  const availability = useMemo(() => {
    const totalMinutes = bookingDurationMinutes();

    const now = new Date();
    const minAllowed = new Date(now.getTime() + MIN_ADVANCE_HOURS * 3600000);
    const operatingEnd = computeDateTime(dateISO, 26);

    return slotHours.map((h) => {
      const slotStart = computeDateTime(dateISO, h);
      const slotEnd = new Date(slotStart.getTime() + totalMinutes * 60000);

      const verdict = classifySlot({
        slotStart,
        slotEnd,
        operatingEnd,
        minAllowed,
        bookings,
      });

      return { hour: h, label: labelBookingSlot(dateISO, h), ...verdict };
    });
  }, [slotHours, dateISO, bookings]);

  return (
    <div className="space-y-4">
      {notice ? (
        <div className="bg-sky-50 border border-slate-200 text-slate-600 font-medium rounded-2xl p-4 text-xs">
          ⚠️ {stripCitationsAndLinks(notice)}
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-100">
        <div className="space-y-1">
          <label className="block text-[10px] uppercase tracking-widest text-slate-500">
            Target Reservation Day
          </label>
          <input
            type="date"
            value={dateISO}
            min={toISODate(new Date())}
            onChange={(e) => setDateISO(e.target.value)}
            className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 text-xs font-normal text-slate-700 focus:outline-none focus:border-sky-500"
          />
        </div>
        <div className="text-right">
          <div className="text-[10px] font-normal uppercase text-slate-500">
            Duration
          </div>
          <div className="text-[15px] font-bold uppercase tracking-widest text-slate-800">
            3 Hours          
          </div>
        </div>
      </div>

      <DecemberBookingPolicyNote date={dateISO} />

      {loadingBookings ? (
        <div className="py-10 flex justify-center">
          <div className="w-8 h-8 border-4 border-slate-200 border-t-[#5b7288] animate-spin rounded-full" />
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
          {availability.filter((slot) => slot.reason !== "buffer").map((s) => {
            const status = reasonToLabel(s.reason);

            const cardClass = availabilityCardClass(s);

            return (
              <button
                key={s.hour}
                disabled={!s.available}
                onClick={() => s.available && onSelectSlot?.({ dateISO, hour: s.hour })}
                className={`min-h-[84px] rounded-xl border p-3 text-center text-xs font-normal transition-all ${cardClass}`}
                type="button"
                title={status}
              >
                <div className="flex h-full flex-col items-center justify-center gap-1.5">
                  <span className="text-[11px] font-semibold leading-snug text-slate-800">{s.label}</span>
                  <span className={`text-[10px] font-normal uppercase tracking-wider ${availabilityStatusClass(s)}`}>
                    {status}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function classifySlot({ slotStart, slotEnd, operatingEnd, minAllowed, bookings }) {
  if (bookings.some(booking => booking.status === "closed" && slotStart < new Date(booking.end_at) && slotEnd > new Date(booking.start_at))) {
    return { available: false, reason: "closed-hours" };
  }
  if (slotEnd > operatingEnd) return { available: false, reason: "closed-hours" };

  const now = new Date();
  const blockingBookings = (bookings || []).filter((booking) =>
    shouldBlockBookingSlot(booking, now)
  );

  // Label the selected hour by its direct relationship to an existing booking.
  // Earlier start times that merely run into this interval are handled as closed
  // in the second pass.
  for (const b of blockingBookings) {
    const bStart = new Date(b.start_at);
    const bEnd = new Date(b.end_at);
    const bufferBefore = new Date(bStart.getTime() - BUFFER_HOURS * 3600000);
    const bufferAfter = new Date(bEnd.getTime() + BUFFER_HOURS * 3600000);

    if (slotStart >= bStart && slotStart < bEnd) {
      return { available: false, reason: "booked" };
    }
    if (
      (slotStart >= bufferBefore && slotStart < bStart) ||
      (slotStart >= bEnd && slotStart < bufferAfter)
    ) {
      return { available: false, reason: "buffer" };
    }
  }

  for (const b of blockingBookings) {
    const bStart = new Date(b.start_at);
    const bEnd = new Date(b.end_at);
    const bufferBefore = new Date(bStart.getTime() - BUFFER_HOURS * 3600000);
    const bufferAfter = new Date(bEnd.getTime() + BUFFER_HOURS * 3600000);

    if (slotStart < bufferAfter && slotEnd > bufferBefore) {
      return { available: false, reason: "closed-conflict" };
    }
  }

  if (slotStart < minAllowed) return { available: false, reason: "too-soon" };
  return { available: true, reason: "available" };
}

/* =======================
 Component
======================= */
export default function BookingForm({ user, member }) {
  const [tab, setTab] = useState("availability"); // availability | packages | book | manage

  // ✅ FIX: Load directly from local file config instead of calling database table
  const packages = useMemo(() => Object.values(PACKAGE_POLICIES), []);

  const [dateISO, setDateISO] = useState(() => toISODate(new Date()));
  const [bookings, setBookings] = useState([]);
  const [loadingBookings, setLoadingBookings] = useState(false);

  const [selectedHour, setSelectedHour] = useState(null);
  const [notice, setNotice] = useState(null);

  const [successBooking, setSuccessBooking] = useState(null);

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsPkg, setDetailsPkg] = useState(null);

  const [payOpen, setPayOpen] = useState(false);
  const [paymentBooking, setPaymentBooking] = useState(null);
  const [paymentChoice, setPaymentChoice] = useState("");
  const [proofFile, setProofFile] = useState(null);
  const [proofPreview, setProofPreview] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const [myBookings, setMyBookings] = useState([]);
  const [loadingMyBookings, setLoadingMyBookings] = useState(false);

  const [manageFilter, setManageFilter] = useState("all"); // all | upcoming | past

  const [reschedOpen, setReschedOpen] = useState(false);
  const [reschedBooking, setReschedBooking] = useState(null);
  const [reschedDateISO, setReschedDateISO] = useState(() => toISODate(new Date()));
  const [reschedHour, setReschedHour] = useState(null);
  const [reschedLoading, setReschedLoading] = useState(false);
  const [reschedBookings, setReschedBookings] = useState([]);

  const [editBooking, setEditBooking] = useState(null);
  const [editLoading, setEditLoading] = useState(false);

  const [form, setForm] = useState({
    name: "",
    event_type: "",
    contact_number: "",
    email: "",
    guest_count: 1,
    package_id: "",
  });

  useEffect(() => {
    setForm((f) => ({
      ...f,
      name: f.name || member?.customer_name || "",
      contact_number: f.contact_number || member?.["Phone"] || "",
      email: f.email || member?.["Email"] || user?.email || "",
    }));
  }, [member, user]);

  useEffect(() => {
    async function fetchBookingsForDate() {
      setLoadingBookings(true);
      setNotice(null);

      const dayStart = computeDateTime(dateISO, OPERATING_START_HOUR);
      const dayEnd = computeDateTime(dateISO, 26);

      const queryStart = new Date(dayStart.getTime() - BUFFER_HOURS * 3600000).toISOString();
      const queryEnd = new Date(dayEnd.getTime() + BUFFER_HOURS * 3600000).toISOString();

      const [reservations, closures] = await Promise.all([
        supabase
        .from("function_room_bookings")
        .select("id, start_at, end_at, status, created_at, payment_status, payment_proof_url")
        .in("status", ["pending", "confirmed", "cancellation_requested"])
        .lt("start_at", queryEnd)
        .gt("end_at", queryStart)
        .order("start_at", { ascending: true }),
        loadFunctionRoomClosures(supabase, queryStart, queryEnd),
      ]);
      const error = reservations.error || closures.error;
      const data = [...(reservations.data || []), ...(closures.data || []).map(row => ({ ...row, status: "closed" }))];

      if (error) {
        setNotice(error.message);
        setBookings([]);
      } else {
        setBookings(data || []);
      }

      setLoadingBookings(false);
    }

    fetchBookingsForDate();
  }, [dateISO]);

  const slotHours = useMemo(() => buildSlotHours(dateISO, bookings), [dateISO, bookings]);
  const reschedSlotHours = useMemo(
    () => buildSlotHours(reschedDateISO, reschedBookings),
    [reschedDateISO, reschedBookings]
  );

  useEffect(() => {
    if (selectedHour != null && !slotHours.includes(selectedHour)) {
      setSelectedHour(null);
    }
  }, [dateISO, selectedHour, slotHours]);

  useEffect(() => {
    if (reschedHour != null && !reschedSlotHours.includes(reschedHour)) {
      setReschedHour(null);
    }
  }, [reschedDateISO, reschedHour, reschedSlotHours]);

  const availability = useMemo(() => {
    const totalMinutes = bookingDurationMinutes();

    const now = new Date();
    const minAllowed = new Date(now.getTime() + MIN_ADVANCE_HOURS * 3600000);
    const operatingEnd = computeDateTime(dateISO, 26);

    return slotHours.map((h) => {
      const slotStart = computeDateTime(dateISO, h);
      const slotEnd = new Date(slotStart.getTime() + totalMinutes * 60000);

      const verdict = classifySlot({
        slotStart,
        slotEnd,
        operatingEnd,
        minAllowed,
        bookings,
      });
      return { hour: h, label: labelBookingSlot(dateISO, h), ...verdict };
    });
  }, [slotHours, dateISO, bookings]);

  useEffect(() => {
    if (!proofFile) {
      setProofPreview(null);
      return;
    }
    const url = URL.createObjectURL(proofFile);
    setProofPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [proofFile]);

  useEffect(() => {
    async function fetchMyBookings() {
      if (!user?.id) return;
      setLoadingMyBookings(true);
      setNotice(null);

      const cachedSnapshot = await getLocalSnapshot("customer_bookings", { userId: user.id });
      const cached = cachedSnapshot?.data;
      if (Array.isArray(cached)) {
        setMyBookings(cached.map((booking) => withExpiredBookingStatus(booking)));
        setLoadingMyBookings(false);
      }

      if (Array.isArray(cached) && isLocalSnapshotFresh(cachedSnapshot, 2 * 60 * 1000)) return;

      await fetch("/api/bookings/expire-stale", { method: "POST" }).catch(() => null);

      const { data, error } = await supabase
        .from("function_room_bookings")
        .select("*")
        .eq("user_id", user.id)
        .order("start_at", { ascending: false });

      if (error) {
        if (!Array.isArray(cached)) setNotice(error.message);
      } else {
        const normalized = (data || []).map((booking) => withExpiredBookingStatus(booking));
        setMyBookings(normalized);
        await setLocalSnapshot("customer_bookings", normalized, { userId: user.id });
      }

      setLoadingMyBookings(false);
    }
    fetchMyBookings();
  }, [user?.id]);

  const manageGroups = useMemo(() => {
    const now = new Date();
    const upcoming = [];
    const past = [];
    const expired = [];

    for (const b of myBookings || []) {
      const booking = withExpiredBookingStatus(b, now);
      if (booking.status === EXPIRED_BOOKING_STATUS) {
        expired.push(booking);
        continue;
      }
      const isPast = new Date(booking.start_at) < now;
      (isPast ? past : upcoming).push(booking);
    }

    upcoming.sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
    past.sort((a, b) => new Date(b.start_at) - new Date(a.start_at));
    expired.sort((a, b) => new Date(b.created_at || b.start_at) - new Date(a.created_at || a.start_at));

    return { upcoming, past, expired };
  }, [myBookings]);

  useEffect(() => {
    async function fetchBookingsForReschedDate() {
      if (!reschedOpen || !reschedDateISO) return;

      const dayStart = computeDateTime(reschedDateISO, OPERATING_START_HOUR);
      const dayEnd = computeDateTime(reschedDateISO, 26);

      const queryStart = new Date(dayStart.getTime() - BUFFER_HOURS * 3600000).toISOString();
      const queryEnd = new Date(dayEnd.getTime() + BUFFER_HOURS * 3600000).toISOString();

      const [reservations, closures] = await Promise.all([
        supabase
        .from("function_room_bookings")
        .select("id, start_at, end_at, status, created_at, payment_status, payment_proof_url")
        .in("status", ["pending", "confirmed", "cancellation_requested"])
        .lt("start_at", queryEnd)
        .gt("end_at", queryStart)
        .order("start_at", { ascending: true }),
        loadFunctionRoomClosures(supabase, queryStart, queryEnd),
      ]);
      const error = reservations.error || closures.error;
      const data = [...(reservations.data || []), ...(closures.data || []).map(row => ({ ...row, status: "closed" }))];

      if (error) {
        setNotice(error.message);
        setReschedBookings([]);
        return;
      }

      const filtered = (data || []).filter((x) => x.id !== reschedBooking?.id);
      setReschedBookings(filtered);
    }

    fetchBookingsForReschedDate();
  }, [reschedOpen, reschedDateISO, reschedBooking?.id]);

  const reschedAvailability = useMemo(() => {
    if (!reschedOpen || !reschedBooking) return [];

    const extensionHours = Number(reschedBooking.extension_hours || 0);
    const totalMinutes = BASE_BOOKING_MINUTES + extensionHours * 60;

    const now = new Date();
    const minAllowed = new Date(now.getTime() + MIN_ADVANCE_HOURS * 3600000);
    const operatingEnd = computeDateTime(reschedDateISO, 26);

    return reschedSlotHours.map((h) => {
      const slotStart = computeDateTime(reschedDateISO, h);
      const slotEnd = new Date(slotStart.getTime() + totalMinutes * 60000);

      const verdict = classifySlot({
        slotStart,
        slotEnd,
        operatingEnd,
        minAllowed,
        bookings: reschedBookings,
      });

      return { hour: h, label: labelBookingSlot(reschedDateISO, h), ...verdict };
    });
  }, [reschedOpen, reschedBooking, reschedDateISO, reschedBookings, reschedSlotHours]);

  function validateBookingInputs() {
    setNotice(null);

    if (!form.name.trim()) return "Name is required.";
    if (!form.event_type.trim()) return "Event type is required.";
    if (!dateISO) return "Date is required.";
    if (selectedHour == null) return "Time is required.";
    if (!slotHours.includes(selectedHour)) {
      return "Please select one of the available booking slots for this date.";
    }
    if (!form.package_id) return "Please select a package.";
    if (!form.contact_number.trim()) return "Contact number is required.";
    if (!form.email.trim()) return "Email address is required.";

    const guests = Number(form.guest_count || 0);
    if (!guests || guests < 1) return "No. of guests must be at least 1.";

    const now = new Date();
    const selectedStart = computeDateTime(dateISO, selectedHour);
    const minAllowed = new Date(now.getTime() + MIN_ADVANCE_HOURS * 3600000);
    if (selectedStart < minAllowed) {
      return `Booking must be at least ${MIN_ADVANCE_HOURS} hours in advance.`;
    }

    return null;
  }

  function selectSlot(h) {
    setSelectedHour(h);
    setTab("packages");
    setNotice(null);
  }

  function onBookNowClick() {
    const err = validateBookingInputs();
    if (err) return setNotice(err);
    submitBookingRequest();
  }

  async function uploadBookingProof(bookingId) {
    if (!proofFile) return null;
    return uploadProofFile({
      supabase,
      file: proofFile,
      purpose: "booking_proofs",
    });
  }

  function bookingNotifyPayload(booking, overrides = {}) {
    return {
      adminEmail: ADMIN_EMAIL,
      bookingId: booking?.id,
      customerName: booking?.customer_name,
      eventType: booking?.event_type,
      businessDate: booking?.business_date,
      timeLabel: `${formatManilaDateTime(booking?.start_at)} - ${formatManilaDateTime(
        booking?.end_at
      )}`,
      packageId: booking?.package_id,
      guestCount: booking?.guest_count,
      contactNumber: booking?.contact_number,
      customerEmail: booking?.email,
      extensionHours: booking?.extension_hours,
      depositAmount: booking?.deposit_amount,
      ...overrides,
    };
  }

  async function notifyBookingAdmin(booking, overrides = {}) {
    try {
      const response = await fetch("/api/booking-notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bookingNotifyPayload(booking, overrides)),
      });
      if (!response.ok) {
        const error = await response.text();
        console.warn("Booking email notification failed:", error);
        return { sent: false, error };
      }
      return { sent: true };
    } catch (error) {
      console.warn("Booking email notification failed:", error);
      return { sent: false, error: error?.message || "Email notification failed." };
    }
  }

  async function submitBookingRequest() {
    const err = validateBookingInputs();
    if (err) return setNotice(err);

    const start = computeDateTime(dateISO, selectedHour);
    const totalMinutes = bookingDurationMinutes();
    const end = new Date(start.getTime() + totalMinutes * 60000);

    setSubmitting(true);
    setNotice(null);

    try {
      const payload = {
        user_id: user?.id || null,
        member_id: member?.id || null,
        package_id: Number(form.package_id),
        customer_name: form.name.trim(),
        event_type: form.event_type.trim(),
        business_date: dateISO,
        start_at: toManilaOffsetISOString(start),
        end_at: toManilaOffsetISOString(end),
        duration_hours: 3,
        extension_hours: 0,
        guest_count: Number(form.guest_count),
        contact_number: form.contact_number.trim(),
        email: form.email.trim(),
        deposit_amount: DEPOSIT_AMOUNT,
        payment_status: "waiting_for_payment",
        payment_method: null,
        payment_proof_url: null,
        status: "pending",
      };

      const { data: bookingRow, error: bookErr } = await supabase.rpc("create_booking", {
        data: payload,
      });

      if (bookErr) throw bookErr;

      const savedBooking = normalizeRpcRow(bookingRow, payload);
      await notifyBookingAdmin(savedBooking, {
        notificationType: "booking_request",
        paymentMethod: "waiting_for_payment",
      });

      setSuccessBooking(savedBooking);
      if (savedBooking?.id) setMyBookings((prev) => [savedBooking, ...prev]);
      setProofFile(null);
      setProofPreview(null);
      setSelectedHour(null);
      setTab("manage");
    } catch (e) {
      console.error("Booking request failed:", e);
      const msg = String(e?.message || "");
      if (msg.includes("no_overlap_function_room")) {
        setNotice("Selected time is no longer available. Please choose another slot.");
      } else {
        alert(e?.message || "Something went wrong");
        setNotice(e?.message || "Something went wrong");
      }
    } finally {
      setSubmitting(false);
    }
  }

  function openPaymentModal(booking) {
    setPaymentBooking(booking);
    setPaymentChoice("");
    setProofFile(null);
    setProofPreview(null);
    setPayOpen(true);
    setNotice(null);
  }

  async function submitBookingPayment() {
    if (!paymentBooking?.id) return setNotice("Booking record was not found.");
    if (!["cash", "qrph"].includes(paymentChoice)) {
      return setNotice("Please choose Cash or QRPH.");
    }
    if (paymentChoice === "qrph" && !proofFile) {
      return setNotice("Please attach your QRPH payment confirmation.");
    }

    setSubmitting(true);
    setNotice(null);

    try {
      const proofUrl = paymentChoice === "qrph" ? await uploadBookingProof(paymentBooking.id) : null;
      const updatePayload = {
        payment_method: paymentChoice === "qrph" ? "QRPH" : "Cash",
        payment_status: paymentChoice === "cash" ? "cash_pending" : "submitted",
        payment_proof_url: proofUrl,
      };

      const { data, error } = await supabase
        .from("function_room_bookings")
        .update(updatePayload)
        .eq("id", paymentBooking.id)
        .select("*")
        .single();

      if (error) throw error;

      const updatedBooking = data || { ...paymentBooking, ...updatePayload };
      setMyBookings((prev) => prev.map((x) => (x.id === paymentBooking.id ? updatedBooking : x)));
      const notification = await notifyBookingAdmin(updatedBooking, {
        notificationType: paymentChoice === "cash" ? "cash_payment_request" : "payment_proof",
        paymentMethod: paymentChoice === "qrph" ? "QRPH" : "Cash",
        proofUrl,
      });

      setPayOpen(false);
      setPaymentBooking(null);
      setPaymentChoice("");
      setProofFile(null);
      setProofPreview(null);
      setNotice(
        !notification.sent
          ? `Payment details were saved, but the admin email could not be sent: ${notification.error}`
          : paymentChoice === "cash"
          ? "Cash payment request sent. Admin will confirm your payment."
          : "QRPH payment proof sent. Admin will review and approve your booking."
      );
    } catch (e) {
      console.error("Payment update failed:", e);
      setNotice(e?.message || "Unable to submit payment details.");
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmPaymentAndSubmit() {
    const err = validateBookingInputs();
    if (err) return setNotice(err);
    if (!proofFile) return setNotice("Please attach a screenshot of your payment confirmation.");

    const start = computeDateTime(dateISO, selectedHour);
    const totalMinutes = bookingDurationMinutes();
    const end = new Date(start.getTime() + totalMinutes * 60000);

    setSubmitting(true);
    setNotice(null);

    try {
      const proofUrl = await uploadProofFile({
        supabase,
        file: proofFile,
        purpose: "booking_proofs",
      });

      const payload = {
        user_id: user?.id || null,
        member_id: member?.id || null,
        package_id: Number(form.package_id),
        customer_name: form.name.trim(),
        event_type: form.event_type.trim(),
        business_date: dateISO,
        start_at: toManilaOffsetISOString(start),
        end_at: toManilaOffsetISOString(end),
        duration_hours: 3,
        extension_hours: 0,
        guest_count: Number(form.guest_count),
        contact_number: form.contact_number.trim(),
        email: form.email.trim(),
        deposit_amount: DEPOSIT_AMOUNT,
        payment_status: "submitted",
        payment_proof_url: proofUrl,
        status: "pending",
      };

      const { data: bookingRow, error: bookErr } = await supabase.rpc("create_booking", {
        data: payload,
      });

      if (bookErr) throw bookErr;

      try {
        await fetch("/api/booking-notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            adminEmail: ADMIN_EMAIL,
            bookingId: bookingRow?.id,
            customerName: payload.customer_name,
            eventType: payload.event_type,
            businessDate: payload.business_date,
            timeLabel: `${formatManilaDateTime(payload.start_at)} - ${formatManilaDateTime(payload.end_at)}`,
            packageId: payload.package_id,
            guestCount: payload.guest_count,
            contactNumber: payload.contact_number,
            customerEmail: payload.email,
            extensionHours: payload.extension_hours,
            depositAmount: payload.deposit_amount,
            proofUrl,
          }),
        });
      } catch {}

      setSuccessBooking(bookingRow);
      setPayOpen(false);
      setProofFile(null);
      setProofPreview(null);
      setSelectedHour(null);
      setTab("availability");
    } catch (e) {
      console.error("❌ FULL ERROR:", e);
      const msg = String(e?.message || "");
      if (msg.includes("no_overlap_function_room")) {
        setNotice("Selected time is no longer available. Please choose another slot.");
      } else {
        alert(e?.message || "Something went wrong");
        setNotice(e?.message || "Something went wrong");
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (successBooking) {
    return (
      <div className="min-h-screen bg-[#f0f7fb] flex items-center justify-center px-4">
        <div className="bg-[#fffdf8] rounded-[28px] border border-emerald-900/10 shadow-xl shadow-emerald-950/5 p-6 max-w-md w-full space-y-5 animate-in fade-in">
          <div className="text-center space-y-1">
            <p className="text-[10px] uppercase tracking-widest text-slate-500">
              Booking Request Sent
            </p>
            <h2 className="text-xl font-semibold text-slate-800">
              Your date is being held
            </h2>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2 text-sm">
            <p>
              <span className="text-slate-500">Reference:</span>{" "}
              <b>{successBooking.reference_code || successBooking.id}</b>
            </p>
            <p>
              <span className="text-slate-500">Name:</span>{" "}
              <b>{successBooking.customer_name}</b>
            </p>
            <p>
              <span className="text-slate-500">Date:</span>{" "}
              <b>{formatDate(successBooking.business_date)}</b>
            </p>
            <p>
              <span className="text-slate-500">Status:</span>{" "}
              <b className="text-blue-500">Waiting for Payment</b>
            </p>
          </div>

          <p className="text-[12px] text-slate-500 text-center leading-relaxed">
            A PHP 1,000 reservation fee is required to secure your booking. Choose Cash or QRPH
            within 24 hours. If payment details are not submitted, the date and time will reopen
            automatically.
          </p>

          <button
            onClick={() => {
              const booking = successBooking;
              setSuccessBooking(null);
              setTab("manage");
              openPaymentModal(booking);
            }}
            className="w-full py-3 rounded-xl bg-[#0b6942] font-bold text-white text-[11px] uppercase tracking-widest active:scale-95 hover:bg-[#095937]"
          >
            Pay Reservation Fee
          </button>
          <button
            type="button"
            onClick={() => {
              setSuccessBooking(null);
              setTab("manage");
            }}
            className="w-full py-2 text-xs font-medium text-slate-500 hover:text-slate-800"
          >
            I’ll pay later
          </button>
        </div>
      </div>
    );
  }

  function renderBookingCard(b) {
    b = withExpiredBookingStatus(b);
    const now = new Date();
    const isPast = new Date(b.start_at) < now;
    const isPending = b.status === "pending";
    const isConfirmed = b.status === "confirmed";
    const isExpired = b.status === EXPIRED_BOOKING_STATUS;
    const isReadOnly = isCustomerBookingReadOnly(b);
    const allowChange = !isReadOnly && !isPast && (isPending || canChangeBooking(b.start_at));
    const allowReschedule = !isReadOnly && !isPast && (
      (isPending && !isDecemberBooking(b)) || canRescheduleBooking(b)
    );
    const canCancel = !isReadOnly && !isPast && (isPending || isConfirmed);

    const statusMap = {
      confirmed: { text: "Confirmed", color: "bg-green-100 text-green-700" },
      pending: { text: "Pending", color: "bg-blue-100 text-blue-700" },
      expired: { text: "Expired", color: "bg-slate-200 text-slate-700" },
      rejected: { text: "Cancelled", color: "bg-slate-100 text-slate-700" },
      cancelled_gc: { text: "Gift Certificate", color: "bg-yellow-100 text-yellow-700" },
      cancelled: { text: "Cancelled", color: "bg-slate-100 text-slate-700" },
      cancellation_requested: { text: "Cancel Request", color: "bg-orange-100 text-orange-700" },
    };

    const status = statusMap[b.status] || {
      text: String(b.status || "Unknown"),
      color: "bg-slate-100 text-slate-600",
    };

    const paymentStatusMap = {
      waiting_for_payment: {
        text: "Waiting for payment",
        color: "bg-amber-50 text-amber-700 border-amber-200",
      },
      cash_pending: {
        text: "Cash payment pending",
        color: "bg-orange-50 text-orange-700 border-orange-200",
      },
      submitted: { text: "Proof submitted", color: "bg-sky-50 text-sky-700 border-sky-200" },
      approved: {
        text: "Payment approved",
        color: "bg-emerald-50 text-emerald-700 border-emerald-200",
      },
      expired: {
        text: "Payment hold expired",
        color: "bg-slate-50 text-slate-700 border-slate-200",
      },
    };
    const paymentStatus = isExpired
      ? paymentStatusMap.expired
      : paymentStatusMap[b.payment_status] || null;
    const canSubmitPayment = !isExpired && !isPast && b.status === "pending" && b.payment_status === "waiting_for_payment";

    return (
      <div
        key={b.id}
        className={`bg-white rounded-2xl border border-sky-50 shadow-sm p-5 transition-all ${
          isPast || isExpired ? "opacity-70" : "hover:shadow-md"
        }`}
      >
        <div className="flex justify-between items-start gap-4">
          <div className="space-y-1 min-w-0">
            <p className="text-xs tracking-widest text-slate-500 uppercase">Reference</p>
            <p className="text-sm font-semibold text-slate-800 truncate">
              {b.reference_code || b.id}
            </p>

            <p className="text-xs text-slate-500">
              <b>{formatDate(b.business_date)}</b> / {formatDateTime(b.start_at)}
            </p>

            <div className="flex items-center gap-2 mt-2 flex-wrap">
              <span className={`inline-block px-3 py-1 text-xs rounded-full font-medium ${status.color}`}>
                {status.text}
              </span>

              <span className="inline-block px-3 py-1 text-xs rounded-full font-medium bg-slate-50 text-slate-600 border border-slate-200">
                Guests: {b.guest_count || 0}
              </span>
              {Number(b.extension_hours || 0) > 0 ? (
                <span className="inline-block px-3 py-1 text-xs rounded-full font-medium bg-slate-50 text-slate-600 border border-slate-200">
                  Admin extension: {b.extension_hours}h
                </span>
              ) : null}
              {paymentStatus && (
                <span className={`inline-block px-3 py-1 text-xs rounded-full font-medium border ${paymentStatus.color}`}>
                  {paymentStatus.text}
                </span>
              )}
            </div>

            {!isPast && !allowChange && !isReadOnly && (
              <p className="text-[11px] text-slate-500 mt-2">
                Changes disabled — must be at least {RESCHEDULE_MIN_DAYS} days before booking.
              </p>
            )}

            {isExpired && (
              <p className="text-[11px] text-slate-500 mt-2">
                Booking expired because no payment proof was submitted within 24 hours.
              </p>
            )}

            {isReadOnly && !isExpired && (
              <p className="text-[11px] text-slate-500 mt-2">
                This booking is read-only and can no longer be updated.
              </p>
            )}

            {isPast && (
              <p className="text-[11px] text-slate-500 mt-2">
                Past booking — actions are disabled.
              </p>
            )}
          </div>

          {!isPast && !isReadOnly && (
            <div className="flex flex-col gap-2 min-w-[140px]">
              {canSubmitPayment && (
                <button
                  onClick={() => openPaymentModal(b)}
                  className="w-full py-2 rounded-lg text-xs font-bold bg-white text-white hover:bg-sky-600"
                >
                  Payment
                </button>
              )}

              <button
                disabled={!allowChange}
                onClick={() => allowChange && setEditBooking({ ...b })}
                className={`w-full py-2 rounded-lg text-xs font-bold ${
                  allowChange
                    ? "bg-white text-white hover:bg-blue-600"
                    : "bg-slate-100 text-slate-500 cursor-not-allowed"
                }`}
              >
                Update
              </button>

              <button
                disabled={!allowReschedule}
                onClick={() => {
                  if (!allowReschedule) return;
                  setReschedBooking(b);
                  setReschedDateISO(toISODate(new Date(b.start_at)));
                  setReschedHour(null);
                  setReschedOpen(true);
                }}
                className={`w-full py-2 rounded-lg text-xs font-bold ${
                  allowReschedule
                    ? "border border-slate-200 bg-white hover:bg-slate-50"
                    : "bg-slate-100 text-slate-500 cursor-not-allowed"
                }`}
              >
                Reschedule
              </button>

              {canCancel && (
              <button
                onClick={async () => {
                  const nextStatus = isPending ? "cancelled" : "cancellation_requested";
                  const message = isDecemberBooking(b)
                    ? "Cancel this December booking? The reservation fee is forfeited and will not be converted to a gift certificate (GC)."
                    : isPending
                    ? "Cancel this pending booking?"
                    : "Request cancellation for this approved booking? Admin approval is required before the reservation fee is converted to a gift certificate.";
                  const ok = confirm(
                    message
                  );
                  if (!ok) return;

                  let error = null;
                  let cancellationEmailError = "";
                  if (isPending) {
                    try {
                      const { data } = await supabase.auth.getSession();
                      const response = await fetch("/api/bookings/cancel", { method: "POST",
                        headers: { "Content-Type": "application/json", Authorization: `Bearer ${data?.session?.access_token || ""}` },
                        body: JSON.stringify({ bookingId: b.id }) });
                      const result = await response.json();
                      if (!response.ok) error = { message: result.error || "Unable to cancel booking." };
                      else if (result.emailSent === false) cancellationEmailError = " Cancellation saved, but its email could not be sent. Please contact JUJA for assistance.";
                    } catch { error = { message: "Unable to verify cancellation. Refresh the booking before retrying." }; }
                  } else {
                    const result = await supabase.from("function_room_bookings").update({ status: nextStatus }).eq("id", b.id);
                    error = result.error;
                  }

                  if (error) {
                    setNotice(error.message);
                    return;
                  }

                  setMyBookings((prev) =>
                    prev.map((x) => (x.id === b.id ? { ...x, status: nextStatus } : x))
                  );
                  if (nextStatus === "cancellation_requested") {
                    await notifyBookingAdmin({ ...b, status: nextStatus }, {
                      notificationType: "cancellation_request",
                      paymentMethod: b.payment_method || b.payment_status || "approved",
                    });
                  }

                  setNotice(
                    (isDecemberBooking(b)
                      ? (isPending ? "Booking cancelled. The reservation fee is forfeited; no GC will be issued." : "Cancellation request sent. The reservation fee is forfeited; no GC will be issued.")
                      : isPending
                      ? "Booking cancelled."
                      : "Cancellation request sent. Admin will review the gift certificate conversion.") + cancellationEmailError
                  );
                }}
                className="w-full py-2 rounded-lg text-xs font-bold bg-red-500 text-white hover:bg-red-600"
              >
                Cancel
              </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div data-booking-workspace className="space-y-4 md:space-y-6 animate-in fade-in duration-500">
      <div data-booking-heading className="overflow-hidden rounded-[28px] border border-emerald-900/10 bg-gradient-to-br from-[#fffdf8] to-[#f3f0e8] shadow-sm">
        <div className="p-5 md:p-7">
          <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-[#0b6942]">
            Function room reservation
          </p>
          <h2 className="mt-2 font-serif text-3xl font-medium tracking-tight text-slate-800 md:text-4xl">
            Make the occasion yours.
          </h2>
          <p className="mt-2 max-w-xl text-xs leading-relaxed text-slate-500 md:text-sm">
            Choose an available three-hour schedule, find the right package, and complete your
            event details. Your slot is held for 24 hours while you arrange the reservation fee.
          </p>
        </div>

        <div data-booking-steps className="grid grid-cols-3 border-t border-emerald-900/10 bg-white/70">
          {[
            ["availability", "1", "Date & time"],
            ["packages", "2", "Package"],
            ["book", "3", "Event details"],
          ].map(([key, number, label]) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                aria-pressed={active}
                className={`flex min-w-0 items-center justify-center gap-2 px-2 py-3 text-[10px] font-semibold uppercase tracking-wider transition md:text-xs ${
                  active
                    ? "bg-[#0b6942] text-white"
                    : "text-slate-500 hover:bg-emerald-950/[0.04] hover:text-slate-800"
                }`}
              >
                <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border text-[9px] ${active ? "border-white/50" : "border-slate-300"}`}>
                  {number}
                </span>
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setTab("manage")}
          aria-pressed={tab === "manage"}
          className={`rounded-full border px-4 py-2 text-[10px] font-semibold uppercase tracking-widest transition ${
            tab === "manage"
              ? "border-[#0b6942] bg-[#0b6942] text-white"
              : "border-slate-200 bg-white text-slate-600 hover:border-[#0b6942]/40"
          }`}
        >
          My Bookings
        </button>
      </div>

      {notice && (
        <div className="bg-white border border-slate-200 text-slate-700 rounded-xl p-3 text-[12px]">
          {stripCitationsAndLinks(notice)}
        </div>
      )}

      {/* Availability */}
      {tab === "availability" && (
        <div className="bg-[#fffdf8] rounded-2xl md:rounded-[28px] border border-emerald-900/10 shadow-sm p-5 md:p-6 space-y-4">
          <div className="flex items-end justify-between gap-4 flex-wrap">
            <div>
              <p className="text-[10px] uppercase tracking-widest text-slate-500">Select Date</p>
              <input
                type="date"
                value={dateISO}
                min={toISODate(new Date())}
                onChange={(e) => setDateISO(e.target.value)}
                className="mt-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm"
              />
              <p className="text-[10px] text-slate-500 mt-1">
                Must be at least {MIN_ADVANCE_HOURS} hours in advance.
              </p>
            </div>

            <div className="text-right">
              <p className="text-[10px] uppercase tracking-widest text-slate-500">Duration</p>
              <p className="mt-2 text-sm text-slate-700">3 hours</p>
            </div>
          </div>

          <div className="text-[11px] text-slate-500">
            Default booking slots: <b>10:00 AM - 1:00 PM</b>, <b>2:00 PM - 5:00 PM</b>,{" "}
            <b>6:00 PM - 9:00 PM</b>, and <b>10:00 PM - 1:00 AM</b> (next day). Available slots adjust around existing bookings with a one-hour gap, ending by 2 AM.
            A one-hour preparation buffer is protected before and after every reservation.
          </div>

          <DecemberBookingPolicyNote date={dateISO} />

          {loadingBookings ? (
            <div className="min-h-[120px] flex items-center justify-center">
              <div className="w-8 h-8 border-4 border-sky-200 border-t-[#5b7288] animate-spin rounded-full" />
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {availability.filter((slot) => slot.reason !== "buffer").map((s) => {
                const status = reasonToLabel(s.reason);
                const statusClass = availabilityStatusClass(s);

                return (
                  <button
                    type="button"
                    key={s.hour}
                    onClick={() => s.available && selectSlot(s.hour)}
                    className={`p-3 rounded-xl border text-left transition-all active:scale-95 ${
                      s.available
                        ? "bg-white border-emerald-900/10 hover:border-[#0b6942]/40 hover:bg-emerald-50/50"
                        : availabilityCardClass(s)
                    }`}
                    disabled={!s.available}
                  >
                    <p className="text-[11px] font-semibold text-slate-800">{s.label}</p>
                    <p className={`text-[10px] mt-1 ${statusClass}`}>{status}</p>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Packages */}
      {tab === "packages" && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#0b6942]">
                Step 2
              </p>
              <h3 className="mt-1 font-serif text-2xl text-slate-800">Choose your experience</h3>
              <p className="mt-1 text-xs text-slate-500">
                Packages 1–3 include a food and drinks allowance. Packages 4–6 are room rental only.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setTab("availability")}
              className="rounded-full border border-slate-200 bg-white px-4 py-2 text-[10px] font-semibold uppercase tracking-widest text-slate-600"
            >
              Change schedule
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {packages.map((p) => {
            const pid = Number(p.id);
            const policy = PACKAGE_POLICIES[pid];
            const consumable = policy?.rental_fees_inclusions?.consumable_amount ?? null;
            const roomRentalOnly = policy?.rental_fees_inclusions?.room_rental_only ?? false;

            return (
              <div
                key={p.id}
                className={`rounded-2xl border bg-[#fffdf8] p-5 shadow-sm transition md:p-6 ${
                  String(form.package_id) === String(p.id)
                    ? "border-[#0b6942] ring-2 ring-[#0b6942]/10"
                    : "border-emerald-900/10 hover:border-[#0b6942]/35"
                }`}
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-[10px] font-semibold uppercase tracking-widest text-[#0b6942]">
                      {roomRentalOnly ? "Room rental only" : "Food & drinks included"}
                    </p>
                    <h3 className="mt-1 font-serif text-xl font-medium text-slate-800 md:text-2xl">
                      {p.name}
                    </h3>
                    <p className="mt-1 text-lg font-semibold text-slate-800">₱{Number(p.rental_fee).toLocaleString()}</p>

                    <div className="mt-2 space-y-1 min-w-0">
                      <p className="text-[11px] text-slate-500 whitespace-nowrap overflow-hidden text-ellipsis">
                        Capacity up to {p.capacity} guests
                      </p>
                      <p className="text-[11px] leading-relaxed text-slate-600">
                        {policy?.room_usage.additional_guests}
                      </p>
                      <p className="text-[11px] text-slate-500 whitespace-nowrap overflow-hidden text-ellipsis">
                        {roomRentalOnly
                          ? "Room rental only"
                          : `Consumable: ${formatPeso(consumable || 0)}`}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-col gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDetailsPkg(p);
                        setDetailsOpen(true);
                      }}
                      className="px-4 py-2 rounded-full bg-white border border-slate-200 text-slate-700 text-[10px] font-semibold uppercase tracking-widest hover:bg-slate-50 active:scale-95"
                    >
                      Full Details
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setForm((f) => ({ ...f, package_id: String(p.id) }));
                        setTab("book");
                      }}
                      className="px-4 py-2 rounded-full bg-[#0b6942] font-bold text-white text-[10px] uppercase tracking-widest active:scale-95"
                    >
                      Select
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          </div>
        </div>
      )}

      {/* Book Now */}
      {tab === "book" && (
        <div className="bg-[#fffdf8] rounded-2xl md:rounded-[28px] border border-emerald-900/10 shadow-sm p-5 md:p-6 space-y-5">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-widest text-[#0b6942]">Your reservation</p>
              <p className="mt-1 font-serif text-xl text-slate-800">
                <b>{formatDate(dateISO)}</b> ·{" "}
                <b>
                  {selectedHour != null
                    ? labelBookingSlot(dateISO, selectedHour)
                    : "Not selected"}
                </b>
              </p>
              {form.package_id ? (
                <p className="mt-1 text-xs text-slate-500">
                  {packages.find((p) => String(p.id) === String(form.package_id))?.name || `Package ${form.package_id}`} · {form.guest_count || 1} guest(s)
                </p>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => setTab("availability")}
              className="px-4 py-2 rounded-full bg-slate-50 border border-slate-200 text-slate-600 text-[10px] uppercase tracking-widest active:scale-95"
            >
              Pick Time
            </button>
          </div>

          <div>
            <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-2">
              Package Selection
            </label>

            <select
              value={form.package_id}
              onChange={(e) => setForm((f) => ({ ...f, package_id: e.target.value }))}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-3 text-sm"
            >
              <option value="">Select package…</option>
              {packages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — ₱{Number(p.rental_fee).toLocaleString()} (pax {p.capacity})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[
              ["name", "Name", "text", "Full name"],
              ["event_type", "Event Type", "text", "Birthday, Gathering, Meeting..."],
              ["contact_number", "Contact Number", "tel", "09XX XXX XXXX"],
              ["email", "Email Address", "email", "name@email.com"],
            ].map(([key, lbl, type, ph]) => (
              <div key={key}>
                <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-2">
                  {lbl}
                </label>
                <input
                  type={type}
                  value={form[key] ?? ""}
                  placeholder={ph}
                  onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-3 text-sm"
                />
              </div>
            ))}

            <div>
              <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-2">
                No. of Guests
              </label>
              <input
                type="number"
                min={1}
                value={form.guest_count}
                onChange={(e) =>
                  setForm((f) => ({ ...f, guest_count: Number(e.target.value) }))
                }
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-3 text-sm"
              />
            </div>
          </div>

          <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 text-xs leading-relaxed text-amber-900">
            <b>Reservation fee: ₱{DEPOSIT_AMOUNT.toLocaleString()}</b><br />
            After submitting, choose Cash or QRPH within {PAYMENT_HOLD_HOURS} hours to keep this schedule.
          </div>

          <DecemberBookingPolicyNote date={dateISO} />

          <button
            type="button"
            onClick={onBookNowClick}
            disabled={submitting}
            className="w-full py-3.5 rounded-xl bg-[#0b6942] font-bold text-white text-[11px] md:text-[12px] uppercase tracking-widest hover:bg-[#095937] active:scale-95 disabled:opacity-60"
          >
            Submit Reservation Request
          </button>
        </div>
      )}

      {/* Manage Booking */}
      {tab === "manage" && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl md:rounded-[28px] border border-sky-50 shadow-sm p-5 md:p-6">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div>
                <h3 className="text-xl font-semibold text-slate-800">Manage Your Bookings</h3>
                <p className="text-sm text-slate-500 mt-1">
                  Updates require at least <b>{RESCHEDULE_MIN_DAYS} days</b> before your event. Rescheduling follows your booking date’s policy.
                </p>
              </div>

              <div className="w-full sm:w-auto">
                <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-2">
                  View
                </label>
                <select
                  value={manageFilter}
                  onChange={(e) => setManageFilter(e.target.value)}
                  className="w-full sm:w-[180px] bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm"
                >
                  <option value="all">All</option>
                  <option value="upcoming">Upcoming</option>
                  <option value="past">Past</option>
                  <option value="expired">Expired</option>
                </select>
              </div>
            </div>
          </div>

          {loadingMyBookings ? (
            <div className="flex justify-center py-12">
              <div className="w-8 h-8 border-4 border-sky-200 border-t-[#5b7288] rounded-full animate-spin" />
            </div>
          ) : myBookings.length === 0 ? (
            <div className="bg-white rounded-2xl border border-sky-50 shadow-sm p-6 text-center">
              <p className="text-slate-500 text-sm">No bookings found.</p>
            </div>
          ) : (
            <div className="space-y-6">
              {(manageFilter === "all" || manageFilter === "upcoming") && (
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold text-slate-700">Upcoming</h4>
                  {manageGroups.upcoming.length === 0 ? (
                    <div className="bg-white rounded-2xl border border-sky-50 shadow-sm p-6 text-center">
                      <p className="text-slate-500 text-sm">No upcoming bookings.</p>
                    </div>
                  ) : (
                    manageGroups.upcoming.map(renderBookingCard)
                  )}
                </div>
              )}

              {(manageFilter === "all" || manageFilter === "expired") && (
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold text-slate-700">Expired</h4>
                  {manageGroups.expired.length === 0 ? (
                    <div className="bg-white rounded-2xl border border-sky-50 shadow-sm p-6 text-center">
                      <p className="text-slate-500 text-sm">No expired bookings.</p>
                    </div>
                  ) : (
                    manageGroups.expired.map(renderBookingCard)
                  )}
                </div>
              )}

              {(manageFilter === "all" || manageFilter === "past") && (
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold text-slate-700">Past</h4>
                  {manageGroups.past.length === 0 ? (
                    <div className="bg-white rounded-2xl border border-sky-50 shadow-sm p-6 text-center">
                      <p className="text-slate-500 text-sm">No past bookings.</p>
                    </div>
                  ) : (
                    manageGroups.past.map(renderBookingCard)
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Update Booking Modal */}
      {editBooking && (
        <div
          className="fixed inset-0 z-[97] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !editLoading && setEditBooking(null)}
        >
          <div
            className="bg-white rounded-[28px] border border-sky-50 shadow-sm p-6 w-full max-w-md"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <p className="text-[10px] uppercase tracking-widest text-slate-500">Update Booking</p>
                <h3 className="text-lg font-semibold text-slate-800">Booking Info</h3>
              </div>
              <button
                className="w-9 h-9 rounded-full bg-slate-50 hover:bg-slate-100 flex items-center justify-center"
                onClick={() => !editLoading && setEditBooking(null)}
              >
                ✕
              </button>
            </div>

            <p className="text-[11px] text-slate-500 mb-4">
              Pending bookings can update all details. Approved bookings keep the {RESCHEDULE_MIN_DAYS}-day update rule.
            </p>

            {[
              ["customer_name", "Customer Name", "text"],
              ["contact_number", "Contact Number", "tel"],
              ["email", "Email Address", "email"],
            ].map(([key, label, type]) => (
              <div key={key}>
                <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-1">
                  {label}
                </label>
                <input
                  type={type}
                  value={editBooking[key] || ""}
                  onChange={(e) =>
                    setEditBooking((prev) => ({ ...prev, [key]: e.target.value }))
                  }
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-3 text-sm mb-3"
                />
              </div>
            ))}

            <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-1">
              Package
            </label>
            <select
              value={editBooking.package_id}
              onChange={(e) =>
                setEditBooking((prev) => ({ ...prev, package_id: Number(e.target.value) }))
              }
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-3 text-sm mb-3"
            >
              {packages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-1">
              No. of Guests
            </label>
            <input
              type="number"
              min={1}
              value={editBooking.guest_count || 1}
              onChange={(e) =>
                setEditBooking((prev) => ({ ...prev, guest_count: Number(e.target.value) }))
              }
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-3 text-sm mb-3"
            />

            <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-1">
              Event Type
            </label>
            <input
              type="text"
              value={editBooking.event_type || ""}
              onChange={(e) =>
                setEditBooking((prev) => ({ ...prev, event_type: e.target.value }))
              }
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-3 text-sm mb-4"
            />

            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => !editLoading && setEditBooking(null)}
                className="w-full py-3 rounded-xl bg-white border border-slate-200 text-slate-600 text-[11px] uppercase tracking-widest active:scale-95"
              >
                Cancel
              </button>

              <button
                type="button"
                disabled={editLoading}
                onClick={async () => {
                  if (isCustomerBookingReadOnly(editBooking)) {
                    alert("Cancelled or expired bookings can no longer be updated.");
                    setEditBooking(null);
                    return;
                  }
                  const pendingEdit = editBooking.status === "pending";
                  if (!pendingEdit && !canChangeBooking(editBooking.start_at)) {
                    alert(`Updates are only allowed at least ${RESCHEDULE_MIN_DAYS} days before the booking.`);
                    return;
                  }

                  setEditLoading(true);

                  const currentBooking =
                    myBookings.find((booking) => booking.id === editBooking.id) || editBooking;
                  const requestedAt = new Date().toISOString();
                  const requestedBooking = {
                    ...currentBooking,
                    package_id: editBooking.package_id,
                    customer_name: editBooking.customer_name,
                    contact_number: editBooking.contact_number,
                    email: editBooking.email,
                    guest_count: editBooking.guest_count,
                    event_type: editBooking.event_type,
                    status: "pending",
                  };
                  const previousPackageName =
                    packages.find((item) => Number(item.id) === Number(currentBooking.package_id))?.name;
                  const requestedPackageName =
                    packages.find((item) => Number(item.id) === Number(editBooking.package_id))?.name;
                  const previousSnapshot = bookingUpdateSnapshot(currentBooking, previousPackageName);
                  const requestedSnapshot = bookingUpdateSnapshot(requestedBooking, requestedPackageName);
                  const updatePayload = {
                    package_id: editBooking.package_id,
                    customer_name: editBooking.customer_name,
                    contact_number: editBooking.contact_number,
                    email: editBooking.email,
                    guest_count: editBooking.guest_count,
                    event_type: editBooking.event_type,
                    status: "pending",
                    update_requested_at: requestedAt,
                    update_request_type: "details_update",
                    update_request_status: "pending",
                    update_request_previous: previousSnapshot,
                    update_request_requested: requestedSnapshot,
                    update_reviewed_at: null,
                    update_admin_note: null,
                  };

                  const { error } = await supabase
                    .from("function_room_bookings")
                    .update(updatePayload)
                    .eq("id", editBooking.id);

                  if (error) {
                    alert(error.message);
                    setEditLoading(false);
                    return;
                  }

                  setMyBookings((prev) =>
                    prev.map((x) =>
                      x.id === editBooking.id ? { ...x, ...updatePayload } : x
                    )
                  );

                  const notification = await notifyBookingAdmin(requestedBooking, {
                    notificationType: "booking_update_request",
                    referenceCode: currentBooking.reference_code,
                    updateRequestType: "details_update",
                    requestedAt,
                    previousBooking: previousSnapshot,
                    requestedBooking: requestedSnapshot,
                    paymentMethod: currentBooking.payment_method,
                    paymentStatus: currentBooking.payment_status,
                  });

                  setEditLoading(false);
                  setEditBooking(null);
                  setNotice(
                    notification.sent
                      ? "✅ Booking update requested. Waiting for confirmation."
                      : "Booking update requested, but the admin email could not be sent. Please contact JUJA."
                  );
                }}
                className="w-full py-3 rounded-xl bg-slate-600 text-white text-[11px] uppercase tracking-widest active:scale-95 disabled:opacity-60"
              >
                {editLoading ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reschedule Modal */}
      {reschedOpen && reschedBooking && (
        <div
          className="fixed inset-0 z-[96] bg-black/50 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={() => !reschedLoading && setReschedOpen(false)}
        >
          <div
            className="w-full max-w-2xl bg-white rounded-t-[28px] md:rounded-[32px] p-6 md:p-8 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg md:text-xl font-semibold text-slate-800">
                Reschedule Booking
              </h3>
              <button
                type="button"
                onClick={() => !reschedLoading && setReschedOpen(false)}
                className="w-9 h-9 rounded-full bg-slate-50 hover:bg-slate-100 flex items-center justify-center"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3">
              <p className="text-xs text-slate-600">
                Reference: <b>{reschedBooking.reference_code || reschedBooking.id}</b>
              </p>

              <div>
                <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-2">
                  New Date
                </label>
                <input
                  type="date"
                  value={reschedDateISO}
                  min={toISODate(new Date())}
                  onChange={(e) => setReschedDateISO(e.target.value)}
                  className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                {reschedAvailability.filter((slot) => slot.reason !== "buffer").map((s) => {
                  const status = reasonToLabel(s.reason);
                  const statusClass = availabilityStatusClass(s);

                  return (
                    <button
                      key={s.hour}
                      type="button"
                      disabled={!s.available}
                      onClick={() => s.available && setReschedHour(s.hour)}
                      className={`p-3 rounded-xl border text-left transition-all active:scale-95 ${
                        reschedHour === s.hour
                          ? "border-sky-500 bg-sky-50"
                          : availabilityCardClass(s)
                      }`}
                    >
                      <p className="text-[11px] font-semibold text-slate-800">{s.label}</p>
                      <p className={`text-[10px] mt-1 ${statusClass}`}>{status}</p>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={reschedLoading || reschedHour == null}
                onClick={async () => {
                  if (reschedHour == null) return;
                  if (isCustomerBookingReadOnly(reschedBooking)) {
                    setNotice("Cancelled or expired bookings can no longer be rescheduled.");
                    setReschedOpen(false);
                    return;
                  }
                  if (!canRescheduleBooking(reschedBooking, reschedDateISO)) {
                    setNotice(
                      `Reschedule allowed only if at least ${rescheduleMinimumDays(reschedBooking, reschedDateISO)} days before booking.`
                    );
                    return;
                  }

                  setReschedLoading(true);
                  setNotice(null);

                  const ext = Number(reschedBooking.extension_hours || 0);
                  const totalMinutes = BASE_BOOKING_MINUTES + ext * 60;

                  const newStart = computeDateTime(reschedDateISO, reschedHour);
                  const newEnd = new Date(newStart.getTime() + totalMinutes * 60000);
                  const requestedAt = new Date().toISOString();
                  const requestedBooking = {
                    ...reschedBooking,
                    business_date: reschedDateISO,
                    start_at: toManilaOffsetISOString(newStart),
                    end_at: toManilaOffsetISOString(newEnd),
                    extension_hours: ext,
                    status: "pending",
                  };
                  const packageName =
                    packages.find((item) => Number(item.id) === Number(reschedBooking.package_id))?.name;
                  const previousSnapshot = bookingUpdateSnapshot(reschedBooking, packageName);
                  const requestedSnapshot = bookingUpdateSnapshot(requestedBooking, packageName);
                  const updatePayload = {
                    business_date: requestedBooking.business_date,
                    start_at: requestedBooking.start_at,
                    end_at: requestedBooking.end_at,
                    extension_hours: ext,
                    status: "pending",
                    update_requested_at: requestedAt,
                    update_request_type: "reschedule",
                    update_request_status: "pending",
                    update_request_previous: previousSnapshot,
                    update_request_requested: requestedSnapshot,
                    update_reviewed_at: null,
                    update_admin_note: null,
                  };

                  const { error } = await supabase
                    .from("function_room_bookings")
                    .update(updatePayload)
                    .eq("id", reschedBooking.id);

                  if (error) {
                    setNotice(error.message);
                    setReschedLoading(false);
                    return;
                  }

                  setMyBookings((prev) =>
                    prev.map((x) =>
                      x.id === reschedBooking.id
                        ? { ...x, ...updatePayload }
                        : x
                    )
                  );

                  const notification = await notifyBookingAdmin(requestedBooking, {
                    notificationType: "booking_update_request",
                    referenceCode: reschedBooking.reference_code,
                    updateRequestType: "reschedule",
                    requestedAt,
                    previousBooking: previousSnapshot,
                    requestedBooking: requestedSnapshot,
                    paymentMethod: reschedBooking.payment_method,
                    paymentStatus: reschedBooking.payment_status,
                  });

                  setReschedLoading(false);
                  setReschedOpen(false);
                  setNotice(
                    notification.sent
                      ? "✅ Reschedule requested. Waiting for confirmation."
                      : "Reschedule requested, but the admin email could not be sent. Please contact JUJA."
                  );
                }}
                className="w-full py-3.5 rounded-xl bg-slate-600 text-white font-normal text-[11px] md:text-[12px] uppercase tracking-widest hover:bg-sky-500 active:scale-95 disabled:opacity-60"
              >
                {reschedLoading ? "Updating…" : "Confirm Reschedule"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Payment Modal */}
      {payOpen && (
        <div
          className="fixed inset-0 z-[95] bg-black/50 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={() => {
            if (submitting) return;
            setPayOpen(false);
            setPaymentBooking(null);
            setPaymentChoice("");
          }}
        >
          <div
            className="w-full max-w-lg bg-white rounded-t-[28px] md:rounded-[32px] p-6 md:p-7 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg md:text-xl font-semibold text-slate-800">
                Booking Payment
              </h3>
              <button
                type="button"
                onClick={() => {
                  if (submitting) return;
                  setPayOpen(false);
                  setPaymentBooking(null);
                  setPaymentChoice("");
                }}
                className="w-9 h-9 rounded-full bg-slate-50 hover:bg-slate-100 flex items-center justify-center"
              >
                ✕
              </button>
            </div>

            <div className="space-y-4 text-slate-700">
              <p className="text-sm leading-relaxed">
                {stripCitationsAndLinks(
                  `To secure your booking, a ₱${DEPOSIT_AMOUNT.toLocaleString()} non-refundable fee is required.`
                )}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[
                  ["cash", "Cash"],
                  ["qrph", "QRPH"],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => {
                      setPaymentChoice(value);
                      setProofFile(null);
                    }}
                    disabled={submitting}
                    className={`rounded-xl border px-4 py-3 text-sm font-medium transition ${
                      paymentChoice === value
                        ? "border-[#0b6942] bg-emerald-50 text-[#0b6942] ring-2 ring-[#0b6942]/10"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {paymentChoice === "cash" && (
                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-sm text-amber-800">
                  Admin will confirm your cash payment and approve the booking after verification.
                </div>
              )}

              {paymentChoice === "qrph" && (
                <div className="space-y-4 rounded-2xl border border-emerald-900/10 bg-[#f7f4ec] p-4">
                  <div className="text-center">
                    <p className="text-xs font-semibold uppercase tracking-widest text-[#0b6942]">
                      Scan to pay ₱{DEPOSIT_AMOUNT.toLocaleString()}
                    </p>
                    <img
                      src={QR_IMAGE_PATH}
                      alt="JUJA Pasong Tamo QRPH payment code"
                      className="mx-auto mt-3 w-full max-w-[260px] rounded-2xl border border-slate-200 bg-white object-contain p-2"
                    />
                    <p className="mt-2 text-xs leading-relaxed text-slate-500">
                      Complete the transfer in your banking or e-wallet app, then attach the confirmation below.
                    </p>
                  </div>

                  <div>
                    <label className="mb-2 block text-[10px] font-semibold uppercase tracking-widest text-slate-500">
                      Payment confirmation
                    </label>
                    <input
                      type="file"
                      accept="image/*,application/pdf"
                      onChange={(event) => setProofFile(event.target.files?.[0] || null)}
                      className="block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-[#0b6942] file:px-3 file:py-2 file:text-xs file:font-semibold file:text-white"
                    />
                    {proofFile ? (
                      <p className="mt-2 text-xs font-medium text-[#0b6942]">Ready to submit: {proofFile.name}</p>
                    ) : null}
                    {proofPreview && proofFile?.type?.startsWith("image/") ? (
                      <img
                        src={proofPreview}
                        alt="Selected QRPH payment confirmation"
                        className="mt-3 max-h-48 w-full rounded-xl border border-slate-200 bg-white object-contain"
                      />
                    ) : null}
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={submitBookingPayment}
                disabled={
                  submitting ||
                  !["cash", "qrph"].includes(paymentChoice) ||
                  (paymentChoice === "qrph" && !proofFile)
                }
                className="w-full py-3.5 rounded-xl bg-[#0b6942] text-white font-bold text-[11px] md:text-[12px] uppercase tracking-widest hover:bg-[#095937] active:scale-95 disabled:opacity-60"
              >
                {submitting
                  ? "Submitting..."
                  : paymentChoice === "qrph" ? "Submit QRPH Payment" : "Confirm Cash Payment"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full Details Modal */}
      {detailsOpen && detailsPkg && (
        <div
          className="fixed inset-0 z-[90] bg-black/50 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={() => setDetailsOpen(false)}
        >
          <div
            className="w-full max-w-2xl bg-white rounded-t-[28px] md:rounded-[32px] p-6 md:p-8 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {(() => {
              const pid = Number(detailsPkg.id);
              const policy = PACKAGE_POLICIES[pid];
              if (!policy) return <p className="text-slate-700">No policy details found.</p>;
              const rfi = policy.rental_fees_inclusions;

              return (
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-4 mb-2">
                    <div>
                      <p className="text-[10px] uppercase tracking-widest text-slate-500">
                        Full Details
                      </p>
                      <h3 className="text-xl md:text-2xl font-semibold text-slate-900 mt-1">
                        {policy.name}
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDetailsOpen(false)}
                      className="w-9 h-9 rounded-full bg-slate-50 hover:bg-slate-100 flex items-center justify-center"
                      aria-label="Close"
                    >
                      ✕
                    </button>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-2xl p-4">
                    <p className="text-[10px] uppercase tracking-widest text-slate-500 mb-2">
                      1. Room Usage
                    </p>
                    <ul className="space-y-2 text-[12px] text-slate-700 leading-relaxed">
                      <li>• {policy.room_usage.capacity}</li>
                      <li>• {policy.room_usage.additional_guests}</li>
                      <li>• {policy.room_usage.rental_duration}</li>
                    </ul>
                  </div>

                  <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4">
                    <p className="text-[10px] uppercase tracking-widest text-slate-500 mb-2">
                      2. Rental Fees & Inclusions
                    </p>
                    <p className="text-[12px] text-slate-700 mb-3">• {rfi.rental_fee}</p>

                    <p className="text-[11px] uppercase tracking-widest text-slate-500 mb-2">
                      Package Includes
                    </p>
                    <ul className="space-y-2 text-[12px] text-slate-700 leading-relaxed">
                      {rfi.package_includes.map((x) => (
                        <li key={x}>• {x}</li>
                      ))}
                    </ul>

                    <p className="text-[12px] text-slate-700 mt-3">
                      •{" "}
                      {rfi.room_rental_only ? (
                        <b>Room rental only</b>
                      ) : (
                        <>
                          Consumable: <b>{formatPeso(rfi.consumable_amount)}</b>
                        </>
                      )}
                    </p>
                  </div>

                  <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
                    <p className="mb-2 text-[10px] uppercase tracking-widest text-amber-800">
                      3. Extension Policy
                    </p>
                    <p className="text-[12px] leading-relaxed text-amber-950">
                      • {packageExtensionPolicyText(policy.id)}
                    </p>
                  </div>

                  <div className="bg-white border border-sky-200 rounded-2xl p-4">
                    <p className="text-[10px] uppercase tracking-widest text-slate-600 mb-2">
                      4. Food & Beverages
                    </p>
                    <p className="text-[12px] text-slate-700 mb-2">
                      • {policy.food_beverages.policy}
                    </p>
                    {policy.food_beverages.corkage.length > 0 && (
                      <ul className="space-y-1 text-[12px] text-slate-700 leading-relaxed ml-3">
                        {policy.food_beverages.corkage.map((x) => (
                          <li key={x}>◦ {x}</li>
                        ))}
                      </ul>
                    )}
                    {policy.food_beverages.notes && (
                      <p className="text-[12px] text-slate-700 mt-3">
                        • {policy.food_beverages.notes}
                      </p>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}
