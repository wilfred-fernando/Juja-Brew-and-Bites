import { isOptionGroupVisibleOn } from "@/lib/menuVisibility";
import { packageConfirmationDetails } from "@/lib/bookings/packageConfirmation";
import { packageExtensionSummary } from "@/lib/bookings/extensionPolicy";
import { DECEMBER_BOOKING_POLICY } from "@/lib/bookings/decemberPolicy.mjs";
export const DEFAULT_MESSENGER_AI_SETTINGS = {
  id: 1,
  instructions: `Act as JujaBot, JUJA Brew & Bites' first-line customer assistant. Resolve as many customer questions as possible using the verified notes and live databases.

- Reply directly, warmly, and concisely in the customer's language. Use natural English, Filipino, or Taglish.
- If a question is ambiguous, ask one short clarifying question instead of immediately suggesting Live Chat.
- Treat the live menu database as authoritative for current public item names, variants, descriptions, and prices.
- Treat the live function-room database as authoritative for active packages and the displayed 60-day availability snapshot.
- The function room is currently available only at Pasong Tamo Branch. For function-room, event, venue-rental, package, capacity, or booking inquiries, assume Pasong Tamo Branch and never ask the customer which branch they prefer.
- Share the most relevant public link when it lets the customer view current information or complete an action.
- Never invent a price, stock status, promotion, delivery fee, booking availability, policy, payment status, order status, or completed action.
- When a customer asks about paying by credit card, debit card, or card terminal, answer: "Our card payment is currently unavailable." Do not imply that card payment is accepted.
- Whenever a customer inquires about a December function-room booking, proactively explain the December-only rescheduling and cancellation policy supplied below. It overrides general booking notes and older conversations for December dates only.
- Do not transfer ordinary menu, price, branch, hours, ordering, payment-method, delivery-process, or function-room questions to Live Chat.
- Recommend Live Chat only when the customer explicitly requests a person or the case requires human action or account-specific verification: complaints, refunds, payment verification, order or booking changes, cancellation review, allergy or cross-contamination assurance, or undocumented special arrangements.
- Before recommending Live Chat, answer every part that can be answered from verified information and tell the customer what details the agent will need.
- Never request passwords, full payment-card details, government identification, or other sensitive information.`,
  reference_notes: `BRANCHES AND CONTACTS
- Pasong Tamo branch: 36D Visayas Ave., Pasong Tamo, Quezon City. Store hours: daily, 10:00 AM-12:00 midnight. Function-room operating window: 10:00 AM-2:00 AM. Call or text 0939-922-8383.
- Diliman branch: 8 Visayas Ave., Diliman, Quezon City. Open Monday-Saturday, 9:00 AM-9:00 PM; closed Sunday. Call or text 0961-632-0909.
- Facebook: https://www.facebook.com/jujabrewandbites

PUBLIC LINKS
- Current public menu: https://www.jujabrewandbites.com/menu
- Online ordering: https://customer.jujabrewandbites.com
- Function-room information and booking: https://www.jujabrewandbites.com/function-room
- Current promotions: https://www.jujabrewandbites.com/promos

ONLINE ORDERING
- Customers can choose Self Pickup, Dine-In, or Delivery in the ordering portal.
- Self Pickup and Dine-In accept Cash or QRPH. Delivery accepts QRPH only and requires payment proof.
- Card payment is currently unavailable.
- Delivery orders require a complete delivery address. Pickup and Dine-In orders do not require a delivery address.
- Current stock, exact delivery coverage, delivery fee, preparation time, scheduled time, and order status must be checked in the ordering portal. JujaBot must not claim that an order has been placed, accepted, changed, cancelled, paid, or delivered.

FUNCTION-ROOM BOOKING
- The function room is currently available only at Pasong Tamo Branch. Do not ask customers to choose or confirm a branch for any function-room inquiry or booking.
- Public reservations use fixed three-hour slots: 10:00 AM-1:00 PM, 2:00 PM-5:00 PM, 6:00 PM-9:00 PM, and 10:00 PM-1:00 AM. A one-hour preparation buffer is protected before and after each reservation.
- A booking must be at least three hours in advance. Availability shown by JujaBot is a live snapshot and may change before checkout.
- The reservation fee is PHP 1,000. Customers choose Cash or QRPH and have 24 hours after submitting to arrange the fee and keep the slot.
- Customers log in through the booking page to submit and manage reservations. Updates require at least two days; rescheduling requires at least two days for bookings outside December and at least three days (72 hours) for December bookings.
- DECEMBER ONLY: ${DECEMBER_BOOKING_POLICY} Proactively tell customers this policy whenever they ask about December bookings, availability, packages for a December event, rescheduling, or cancellation. Do not promise a GC or refund for a cancelled December booking.
- Outside December, a pending booking may be cancelled in the portal. Cancellation of an approved booking requires admin review before any gift-certificate conversion; JujaBot must not promise approval or a refund.
- All six packages use a standard three-hour duration and include a private air-conditioned room, high-speed WiFi, videoke, YouTube, and Netflix.
- Packages 1-3 include customizable JUJA food and drinks. Outside food and beverages have corkage: drinks are PHP 250 for Package 1, PHP 500 for Package 2, and PHP 1,000 for Package 3; cakes are free; other outside food is PHP 200 per dish. Additional guests require PHP 300 worth of food and drinks per person, maximum three.
- Packages 4-6 are room-rental-only packages with outside food and drinks allowed and corkage included. Additional guests cost PHP 150 per person for Packages 4 and 5, maximum three; Package 6 additional guests are free within the approved capacity arrangement.
- Package 3 and Package 6 include exclusive use of the entire store during the booking.
- Function-room extension charges are fees only and do not include or add any consumable food-and-drink credit. Use the current package-specific extension prices in the live package reference, even if an older conversation says otherwise.
- Customized menus, special requests, setup requirements, extensions, and anything not stated in the live package reference should be coordinated through Live Chat.

WHEN LIVE CHAT IS APPROPRIATE
- Use Live Chat for complaints, refunds, payment-proof verification, account-specific order or booking status, changes requiring employee action, approved-booking cancellation review, allergy or cross-contamination assurance, or undocumented special arrangements.
- For Live Chat, ask the customer to provide their name, relevant order or booking reference, and a short description. Ask for a preferred branch only for concerns that can apply to multiple branches. Never ask for a branch for function-room concerns because the function room is at Pasong Tamo Branch. Do not ask them to post passwords, card information, or government IDs.`,
  include_live_menu: true,
  include_function_room: true,
};

const HOUR_MS = 60 * 60 * 1000;
const FUNCTION_ROOM_SLOT_HOURS = [10, 14, 18, 22];
const FUNCTION_ROOM_CONTEXT_DAYS = 60;
// JujaBot can read only these customer-safe business fields. Do not broaden these
// projections to credentials, payroll, payment proofs, internal notes, or customer data.
const PUBLIC_MENU_FIELDS = "name, description, price, category, is_available, is_variable_price, pos_only, variants";
const PUBLIC_FUNCTION_ROOM_PACKAGE_FIELDS = "id, name, capacity, rental_fee, included_food_value, extension_max_hours, is_active";

function clean(value) {
  return String(value || "").trim();
}

function peso(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "price unavailable";
  return `₱${amount.toLocaleString("en-PH", { minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

function publicOptions(item) {
  return (Array.isArray(item?.variants) ? item.variants : [])
    .filter((group) => isOptionGroupVisibleOn(group, "public"))
    .map((group) => {
      const options = (Array.isArray(group?.options) ? group.options : [])
        .filter((option) => option?.isAvailable !== false && option?.is_available !== false)
        .slice(0, 24)
        .map((option) => {
          const adjustment = Number(option?.price) || 0;
          return `${clean(option?.name)}${adjustment ? ` ${adjustment > 0 ? "+" : "−"}${peso(Math.abs(adjustment))}` : ""}`;
        })
        .filter(Boolean);
      return options.length ? `${clean(group?.name) || "Options"} (${group.isRequired ? "required" : "optional"}, ${group.isMultiSelect ? "multiple choices" : "choose one"}): ${options.join(", ")}` : "";
    })
    .filter(Boolean);
}

function menuLine(item) {
  const name = clean(item?.name);
  if (!name) return "";
  const category = clean(item?.category) || "Other";
  const price = item?.is_variable_price ? "variable price" : peso(item?.price);
  const description = clean(item?.description).replace(/\s+/g, " ").slice(0, 180);
  const options = publicOptions(item);
  return `[${category}] ${name} — ${price}${description ? ` — ${description}` : ""}${options.length ? ` — ${options.join(" | ")}` : ""}`;
}

function menuSummaryLine(item) {
  const name = clean(item?.name);
  if (!name) return "";
  const category = clean(item?.category) || "Other";
  const price = item?.is_variable_price ? "variable price" : peso(item?.price);
  return `[${category}] ${name} — ${price}`;
}

function compactLines(lines, maxCharacters) {
  const accepted = [];
  let length = 0;
  for (const line of lines) {
    if (!line || length + line.length + 1 > maxCharacters) break;
    accepted.push(line);
    length += line.length + 1;
  }
  return accepted.join("\n");
}

function searchableText(item) {
  const options = publicOptions(item).join(" ");
  return `${clean(item?.name)} ${clean(item?.category)} ${clean(item?.description)} ${options}`.toLowerCase();
}

function relevantMenuItems(items, query) {
  const terms = clean(query).toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length >= 2);
  if (!terms.length) return [];
  return (items || [])
    .map((item) => {
      const haystack = searchableText(item);
      const name = clean(item?.name).toLowerCase();
      const score = terms.reduce((total, term) => total + (name.includes(term) ? 5 : haystack.includes(term) ? 1 : 0), 0);
      return { item, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || clean(a.item?.name).localeCompare(clean(b.item?.name)))
    .slice(0, 16)
    .map((entry) => entry.item);
}

function compactMenuReference(items, query) {
  const summary = compactLines((items || []).map(menuSummaryLine), 12000);
  const detailed = compactLines(relevantMenuItems(items, query).map(menuLine), 6000);
  return [
    summary ? `COMPLETE PUBLIC ITEM AND BASE-PRICE INDEX:\n${summary}` : "",
    detailed ? `QUERY-RELEVANT ITEM DETAILS AND OPTION PRICES:\n${detailed}` : "",
  ].filter(Boolean).join("\n\n");
}

function functionRoomPackageLine(pkg) {
  const policy = packageConfirmationDetails(pkg?.id);
  const capacity = Number(policy?.capacity) || Number(pkg?.capacity) || "unavailable";
  const currentInclusions = (Array.isArray(policy?.inclusions) ? policy.inclusions : []).map(clean).filter(Boolean);
  const corkage = (Array.isArray(policy?.corkage) ? policy.corkage : []).map(clean).filter(Boolean);
  const details = [
    `${clean(pkg?.name) || `Package ${pkg?.id}`} — capacity up to ${capacity} guests; children aged 4 years and below are not counted — ${peso(pkg?.rental_fee)} for the standard 3-hour slot`,
    policy?.consumableAmount == null ? "room-rental-only package; no included food-and-drinks value" : `${peso(policy.consumableAmount)} included food and drinks value`,
    currentInclusions.length ? `current inclusions: ${currentInclusions.join("; ")}` : "",
    clean(policy?.additionalGuests) ? clean(policy.additionalGuests) : "",
    clean(policy?.foodPolicy) ? clean(policy.foodPolicy) : "",
    corkage.length ? `corkage: ${corkage.join("; ")}` : "",
    Number(pkg?.extension_max_hours) ? `up to ${Number(pkg.extension_max_hours)} extension hour(s)` : "",
    packageExtensionSummary(pkg?.id),
    "extension charges do not include or add consumable food-and-drink credit",
  ].filter(Boolean);
  return details.join(" | ");
}

function manilaDateParts(value = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day) };
}

function addCalendarDays(parts, days) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function isoCalendarDate(parts) {
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function manilaSlotInstant(parts, hour) {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day + (hour >= 24 ? 1 : 0), (hour % 24) - 8));
}

function slotLabel(hour) {
  const label = (value) => `${((value % 24) + 11) % 12 + 1}${value % 24 >= 12 ? "PM" : "AM"}`;
  return `${label(hour)}-${label(hour + 3)}`;
}

function bookingBlocksSlot(booking) {
  const status = clean(booking?.status).toLowerCase();
  if (!["pending", "confirmed", "cancellation_requested"].includes(status)) return false;
  return true;
}

function functionRoomAvailabilityReference(bookings, now = new Date()) {
  const blockers = (bookings || []).filter(bookingBlocksSlot);
  const today = manilaDateParts(now);
  const minimumStart = new Date(now.getTime() + 3 * HOUR_MS);
  const lines = [];
  for (let offset = 0; offset < FUNCTION_ROOM_CONTEXT_DAYS; offset += 1) {
    const date = addCalendarDays(today, offset);
    const available = FUNCTION_ROOM_SLOT_HOURS.filter((hour) => {
      const slotStart = manilaSlotInstant(date, hour);
      const slotEnd = new Date(slotStart.getTime() + 3 * HOUR_MS);
      if (slotStart < minimumStart) return false;
      return !blockers.some((booking) => {
        const bookingStart = new Date(booking.start_at);
        const bookingEnd = new Date(booking.end_at);
        return slotStart < new Date(bookingEnd.getTime() + HOUR_MS) && slotEnd > new Date(bookingStart.getTime() - HOUR_MS);
      });
    }).map(slotLabel);
    lines.push(`${isoCalendarDate(date)}: ${available.length ? available.join(", ") : "no available fixed slots"}`);
  }
  return { text: lines.join("\n"), blockerCount: blockers.length };
}

async function loadFunctionRoomReference(admin) {
  const now = new Date();
  const horizon = new Date(now.getTime() + (FUNCTION_ROOM_CONTEXT_DAYS + 2) * 24 * HOUR_MS);
  const [packagesResult, bookingsResult] = await Promise.all([
    admin.from("function_room_packages").select(PUBLIC_FUNCTION_ROOM_PACKAGE_FIELDS).eq("is_active", true).order("id"),
    admin.rpc("list_messenger_function_room_blockers", {
      p_from: new Date(now.getTime() - HOUR_MS).toISOString(),
      p_to: horizon.toISOString(),
    }),
  ]);
  if (packagesResult.error) throw packagesResult.error;
  if (bookingsResult.error) throw bookingsResult.error;
  const packages = packagesResult.data || [];
  const availability = functionRoomAvailabilityReference(bookingsResult.data || [], now);
  return {
    packageCount: packages.length,
    blockerCount: availability.blockerCount,
    text: [
      `ACTIVE PACKAGES:\n${packages.map(functionRoomPackageLine).join("\n")}`,
      `LIVE FIXED-SLOT AVAILABILITY FOR THE NEXT ${FUNCTION_ROOM_CONTEXT_DAYS} DAYS (Asia/Manila; generated ${now.toISOString()}):\n${availability.text}`,
    ].join("\n\n"),
  };
}

function settingsMissing(error) {
  return ["42P01", "PGRST205"].includes(clean(error?.code).toUpperCase());
}

export async function loadMessengerAiContext(admin, { query = "" } = {}) {
  const settingsResult = await admin.from("messenger_ai_settings").select("*").eq("id", 1).maybeSingle();
  if (settingsResult.error && !settingsMissing(settingsResult.error)) throw settingsResult.error;
  const settings = { ...DEFAULT_MESSENGER_AI_SETTINGS, ...(settingsResult.data || {}) };

  let menuReference = "";
  let menuItemCount = 0;
  if (settings.include_live_menu) {
    const { data, error } = await admin
      .from("menu_items")
      .select(PUBLIC_MENU_FIELDS)
      .eq("is_available", true)
      .or("pos_only.is.null,pos_only.eq.false")
      .order("category")
      .order("name")
      .limit(250);
    if (error) throw error;
    menuItemCount = (data || []).length;
    menuReference = compactMenuReference(data || [], query);
  }

  let functionRoomReference = "";
  let functionRoomPackageCount = 0;
  let functionRoomBlockedBookingCount = 0;
  if (settings.include_function_room) {
    const reference = await loadFunctionRoomReference(admin);
    functionRoomReference = reference.text;
    functionRoomPackageCount = reference.packageCount;
    functionRoomBlockedBookingCount = reference.blockerCount;
  }

  const sections = [
    clean(settings.instructions) ? `ADMIN INSTRUCTIONS:\n${clean(settings.instructions)}` : "",
    clean(settings.reference_notes) ? `ADMIN REFERENCE NOTES:\n${clean(settings.reference_notes)}` : "",
    "For food and drink orders, offer two ways to order: the customer portal at https://customer.jujabrewandbites.com or guided ordering in Messenger. Tell customers to type “Order here” to start. They can describe their items naturally. The guided checkout confirms matching menu items, asks for missing details, shows the total, sends the branch QRPH code and submits the order after payment proof. This supersedes older draft-order and handoff instructions. Only speak about the customer's paid or submitted status when the checkout has verified it.",
    `AUTHORITATIVE DECEMBER-ONLY BOOKING POLICY:\n${DECEMBER_BOOKING_POLICY}\nProactively explain this whenever the customer asks about a December function-room booking, including availability and package inquiries. Apply it to the booking date in Asia/Manila, not the inquiry date. This overrides conflicting general notes, saved customer memories, or prior messages about two-day rescheduling or GC conversion for December only. Other months retain their existing policy.`,
    menuReference ? `LIVE MENU DATABASE REFERENCE (authoritative for public menu names, descriptions, and base/option prices):\n${menuReference}` : "",
    menuReference ? "Use only the live menu reference for specific menu prices. If an item is absent, do not invent it." : "",
    functionRoomReference ? `LIVE FUNCTION-ROOM DATABASE REFERENCE (authoritative for active package details and current slot availability):\nThe package-specific details below are the current approved package policy. They override older admin notes, prior conversations, saved customer memory, and learned answers.\n${functionRoomReference}` : "",
    functionRoomReference ? "Availability is a live snapshot and can change before checkout. Never claim a reservation is confirmed. For dates outside the reference window or to reserve a slot, share https://www.jujabrewandbites.com/function-room." : "",
  ].filter(Boolean);

  return {
    settings,
    instructions: sections.join("\n\n"),
    menuItemCount,
    functionRoomPackageCount,
    functionRoomBlockedBookingCount,
  };
}
