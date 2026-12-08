import { randomUUID } from "node:crypto";
import { adjustedBookingHours, loadFunctionRoomClosures } from "../bookings/slots.mjs";
import { DECEMBER_BOOKING_POLICY } from "../bookings/decemberPolicy.mjs";

const PREFIX = "JUJA_BOOK:";
const HOUR = 3600000;
const bookingIntent = /^(?:book now|mag-book na|magbook na)[.!?]*$|\b(?:book(?:ing)?|reserv\w*|mag[- ]?book|pa[- ]?book)\b.{0,45}\b(?:function[ -]?room|venue|event room|party room)\b|\bfunction[ -]?room\b.{0,35}\b(?:book now|pa[- ]?book|mag[- ]?book|reserve)\b/i;
const timeFormat = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit", hour12: true,
});

const questions = {
  consent: "Our function room is at Pasong Tamo Branch. Would you like to book now?",
  date: "What date would you like to book? Please use YYYY-MM-DD.",
  package: "Which package would you like? Type 1 to 6. View the packages at https://www.jujabrewandbites.com/function-room.",
  guests: "How many guests will attend? Children aged 4 and below are excluded from the headcount.",
  event: "What type of event is it?",
  name: "What full name should we put on the booking?",
  phone: "What phone number should Admin use to reach you about the booking?",
  email: "What email address should we send your booking confirmation to once Admin approves your request?",
  payment: "How would you like to pay the ₱1,000 reservation fee? Choose Cash or QRPH.",
};

function draftQuery(admin, input) {
  return admin.from("messenger_booking_drafts").select("*").eq("page_id", input.pageId).eq("psid", input.psid);
}

export async function getMessengerBookingTurn(admin, input) {
  if (!input.pageId || (!input.text && !input.payload)) return null;
  const startsBooking = !input.payload && bookingIntent.test(input.text);
  const { data, error } = await draftQuery(admin, input).maybeSingle();
  if (error?.code === "PGRST205") return null;
  if (error) throw error;
  const active = data && data.expires_at > new Date().toISOString() && data.step !== "submitted";
  return active || startsBooking || input.payload.startsWith(PREFIX) ? { draft: data, active, startsBooking } : null;
}

function button(draft, action, title) {
  return { content_type: "text", title, payload: `${PREFIX}${draft.version}:${action}` };
}

function slotLabel(start) {
  return `${timeFormat.format(new Date(start))} to ${timeFormat.format(new Date(Date.parse(start) + 3 * HOUR))}`;
}

function prompt(draft, prefix = "") {
  const { step, details } = draft;
  let text = questions[step];
  let quickReplies = [];
  if (step === "consent") quickReplies = [button(draft, "yes", "Book now"), button(draft, "cancel", "Just asking")];
  if (step === "payment") quickReplies = [button(draft, "cash", "Cash"), button(draft, "qrph", "QRPH")];
  if (step === "slot") {
    text = `Choose a three-hour slot on ${details.date}, or type its number.\n${details.slots.map((slot, i) => `${i + 1}. ${slotLabel(slot)}`).join("\n")}`;
    if (details.date.slice(5, 7) === "12") text += `\n\n${DECEMBER_BOOKING_POLICY}`;
    quickReplies = details.slots.map((_, i) => button(draft, String(i + 1), `Slot ${i + 1}`));
  }
  if (step === "review") {
    text = `Please review your function-room request for Pasong Tamo Branch.\n${details.date}, ${slotLabel(details.start)}\nPackage ${details.package} · ${details.guests} guests · ${details.event}\nName: ${details.name}\nPhone: ${details.phone}\nEmail: ${details.email}\nReservation fee: ₱1,000 via ${details.paymentMethod}. Submit for Admin review?`;
    quickReplies = [button(draft, "submit", "Submit for review"), button(draft, "restart", "Start over")];
  }
  if (step !== "consent") quickReplies.push(button(draft, "cancel", "Cancel request"));
  return { text: prefix + text, quick_replies: quickReplies };
}

async function saveDraft(admin, input, previous, step, details = {}) {
  const fields = {
    page_id: input.pageId, psid: input.psid, version: randomUUID(), step, details,
    expires_at: new Date(Date.now() + 30 * 60000).toISOString(), booking_id: null,
  };
  const table = admin.from("messenger_booking_drafts");
  let operation = table;
  if (previous) {
    operation = table.update(fields).eq("page_id", input.pageId).eq("psid", input.psid).eq("version", previous.version);
    operation = previous.booking_id ? operation.eq("booking_id", previous.booking_id) : operation.is("booking_id", null);
  } else {
    operation = table.insert(fields);
  }
  // A submitted draft may be replaced only by a new booking request.
  const { data, error } = await operation.select("*").maybeSingle();
  if (error && error.code !== "23505") throw error;
  return data;
}

async function availableSlots(admin, date) {
  const midnight = Date.parse(`${date}T00:00:00+08:00`);
  const from = new Date(midnight - HOUR).toISOString();
  const to = new Date(midnight + 27 * HOUR).toISOString();
  const [reservations, closures] = await Promise.all([
    admin.rpc("list_messenger_function_room_blockers", { p_from: from, p_to: to }),
    loadFunctionRoomClosures(admin, from, to),
  ]);
  if (reservations.error || closures.error) throw reservations.error || closures.error;
  const now = new Date();
  return adjustedBookingHours(date, [...reservations.data, ...closures.data.map(row => ({ ...row, status: "closed" }))], now)
    .map((hour) => midnight + Math.round(hour * HOUR))
    .filter((start) => start >= now.getTime() + 3 * HOUR)
    .map((start) => new Date(start).toISOString());
}

async function receipt(admin, bookingId) {
  const { data } = await admin.from("function_room_bookings").select("reference_code").eq("id", bookingId).maybeSingle();
  return { text: `Your Pasong Tamo function-room request was submitted for Admin review. Reference: ${data?.reference_code || bookingId}. Please wait for JUJA to confirm the booking and advise you about payment.` };
}

export async function advanceMessengerBooking(admin, input, turn, notifyAdmin) {
  const { draft, active, startsBooking } = turn;
  const answer = input.text.trim();
  const choice = input.payload.startsWith(PREFIX)
    ? input.payload.slice(PREFIX.length).split(":")
    : [];
  if (draft?.booking_id && choice[0] === draft.version && choice[1] === "submit") {
    await notifyAdmin?.(draft.booking_id);
    return receipt(admin, draft.booking_id);
  }
  if (!active) {
    if (!startsBooking) return { text: "This booking prompt has expired. Type “Book now” to start a new request." };
    const next = await saveDraft(admin, input, draft, "consent");
    return next ? prompt(next) : null;
  }
  if (choice.length && choice[0] !== draft.version) return prompt(draft, "Please use the latest booking prompt.\n\n");
  const action = choice[1] || answer.toLowerCase().replace(/[.!?]+$/, "");
  if (["cancel", "cancel request", "just asking", "not now"].includes(action) || (draft.step === "consent" && ["no", "hindi", "hindi po"].includes(action))) {
    const { error } = await admin.from("messenger_booking_drafts").delete()
      .eq("page_id", input.pageId).eq("psid", input.psid).eq("version", draft.version).is("booking_id", null);
    if (error) throw error;
    return { text: "Okay. You can type “Book now” whenever you’re ready." };
  }

  const details = { ...draft.details };
  const next = async (step, prefix = "", fields = details) => {
    const saved = await saveDraft(admin, input, draft, step, fields);
    return saved ? prompt(saved, prefix) : null;
  };
  if (draft.step !== "consent" && (action === "restart" || action === "start over")) return next("date", "", {});
  switch (draft.step) {
    case "consent":
      return ["yes", "yes po", "oo", "oo po", "opo", "book now", "sige", "sige po"].includes(action)
        ? next("date") : prompt(draft);
    case "date": {
      const timestamp = Date.parse(`${answer}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(answer) || !Number.isFinite(timestamp) ||
          new Date(timestamp).toISOString().slice(0, 10) !== answer || timestamp > Date.now() + 366 * 24 * HOUR) return prompt(draft);
      const slots = await availableSlots(admin, answer);
      return slots.length ? next("slot", "", { date: answer, slots }) : prompt(draft, "There are no available slots on that date.\n\n");
    }
    case "slot": {
      const start = /^\d+$/.test(action) && details.slots[Number(action) - 1];
      if (!start) return prompt(draft);
      return next("package", "", { date: details.date, start });
    }
    case "package": {
      const match = /^(?:package\s*)?([1-6])$/i.exec(answer);
      if (!match) return prompt(draft);
      const { data, error } = await admin.from("function_room_packages").select("id, capacity")
        .eq("id", Number(match[1])).eq("is_active", true).maybeSingle();
      if (error) throw error;
      if (!data) return prompt(draft, "That package is unavailable.\n\n");
      return next("guests", "", { ...details, package: data.id, maxGuests: data.capacity + (data.id === 6 ? 0 : 3) });
    }
    case "guests": {
      const guests = Number(answer);
      if (!/^\d+$/.test(answer) || guests < 1 || guests > details.maxGuests) {
        return { ...prompt(draft, `This package can accept up to ${details.maxGuests} guests for a Messenger booking.\n\n`), quick_replies: [button(draft, "restart", "Start over"), button(draft, "cancel", "Cancel request")] };
      }
      return next("event", "", { ...details, guests });
    }
    case "event":
    case "name": {
      const limit = draft.step === "name" ? 120 : 80;
      if (answer.length < 2 || answer.length > limit || /[\r\n]/.test(answer)) return prompt(draft);
      return next(draft.step === "name" ? "phone" : "name", "", { ...details, [draft.step]: answer });
    }
    case "phone": {
      const phone = answer.replace(/[\s()-]/g, "");
      return /^\+?\d{7,15}$/.test(phone) ? next("email", "", { ...details, phone }) : prompt(draft);
    }
    case "email":
      return answer.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(answer)
        ? next("payment", "", { ...details, email: answer }) : prompt(draft);
    case "payment":
      return ["cash", "qrph", "qr ph"].includes(action)
        ? next("review", "", { ...details, paymentMethod: action === "cash" ? "Cash" : "QRPH" })
        : prompt(draft);
    case "review": {
      if (!details.paymentMethod) return next("payment");
      if (action !== "submit" && action !== "submit for review") return prompt(draft);
      const { data, error } = await admin.rpc("submit_messenger_booking_with_payment", {
        p_page_id: input.pageId, p_psid: input.psid, p_version: draft.version,
      });
      if (["23P01", "22023"].includes(error?.code)) return next("date", "The booking details could not be accepted. Please choose the date and slot again.\n\n", {});
      if (error) throw error;
      await notifyAdmin?.(data);
      return receipt(admin, data);
    }
    default:
      return null;
  }
}
