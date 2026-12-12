"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import { GripVertical, Plus, Printer, Save, Trash2 } from "lucide-react";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { getSupabaseClient } from "@/lib/supabase/client";
import { manilaDate } from "@/lib/businessDay";
import { isOptionGroupVisibleOn } from "@/lib/menuVisibility";
import styles from "./quotation.module.css";

const panel = "space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm";
const field = "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const primary = "inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
const secondary = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50";
const savedPageSize = 20;
const pickupDeliveryTerms = [
  "Full payment is required to confirm and secure your advance order.",
  "All orders, requested items, quantities, and preferred fulfillment dates and times are subject to availability and confirmation by JUJA Brew & Bites.",
  "The quoted amount covers only the specified items and quantities. Additional orders, modifications, delivery fees, and other applicable charges shall be confirmed before proceeding.",
  "Customers are responsible for verifying all order details, including contact information, delivery address, and preferred fulfillment schedule.",
  "Requests for changes, cancellations, or rescheduling must be communicated as early as possible and are subject to approval. Orders already prepared or in preparation may no longer be eligible for cancellation or refund.",
  "Delivery schedules may be affected by traffic, weather conditions, courier availability, and other circumstances beyond our reasonable control.",
  "For pick-up orders, customers are expected to collect their orders at the agreed date, time, and branch.",
  "Customers must disclose any food allergies or dietary restrictions before confirming their orders. While reasonable precautions are taken, an allergen-free environment cannot be guaranteed.",
  "Proper food handling, storage, and timely consumption upon receipt are the customer's responsibility.",
  "By confirming the order and making payment, the customer acknowledges and agrees to these Terms and Conditions.",
];
const eventTerms = [
  "A 50% down payment is required to confirm and secure the event booking, with the remaining 50% due on the day of the event, unless an alternative payment arrangement has been approved by JUJA Brew & Bites.",
  "All bookings are subject to the availability of the requested event date, time, menu selections, equipment, and service personnel.",
  "The quoted amount covers only the agreed menu, quantities, service duration, equipment, and package inclusions specified in the quotation.",
  "Additional guests, menu modifications, extended service hours, transportation, manpower, and other services outside the agreed package may incur additional charges.",
  "Customers must provide accurate event details, including the venue address, guest count, event schedule, contact person, and venue requirements.",
  "Changes to the confirmed booking, including menu selections, guest count, venue, and schedule, are subject to availability, approval, and applicable price adjustments.",
  "Cancellation and rescheduling requests must be communicated in advance. Payments covering committed expenses, purchased ingredients, prepared items, manpower, and other non-recoverable costs may be non-refundable.",
  "The customer shall ensure that the event venue provides adequate space, accessibility, electricity, water supply, and other facilities necessary for the agreed service, where applicable.",
  "Venue entrance fees, parking fees, permits, and other venue-related charges shall be shouldered by the customer unless otherwise specified in the quotation.",
  "Service duration shall follow the agreed schedule. Extensions are subject to availability and additional charges.",
  "For outdoor events, the customer must provide suitable shelter and a safe working area to protect food, equipment, and service personnel from adverse weather conditions.",
  "JUJA Brew & Bites shall not be held responsible for delays or service interruptions caused by circumstances beyond its reasonable control, including severe weather, venue restrictions, power interruptions, and force majeure events.",
  "Customers must disclose any food allergies or dietary restrictions before confirming the booking. While reasonable precautions are taken, the absence of allergens or cross-contact cannot be guaranteed.",
  "Proper handling, storage, and consumption of leftover food after turnover shall be the customer's responsibility.",
  "Any loss or damage to JUJA Brew & Bites equipment, utensils, or other property caused by the customer or their guests may be charged accordingly.",
  "By confirming the booking and making the down payment, the customer acknowledges and agrees to the quotation, package inclusions, and these Terms and Conditions.",
];
const dineInTerms = [
  "Full payment is required to confirm your advance order.",
  "Items and the requested date and time are subject to availability and confirmation by JUJA Brew & Bites.",
  "The quoted total covers the listed items and quantities. We will confirm any price adjustment before proceeding with changes.",
  "Review the order details and contact JUJA Brew & Bites as soon as possible to request a change or cancellation.",
];
const termsByFulfillment = {
  Pickup: pickupDeliveryTerms,
  Delivery: pickupDeliveryTerms,
  "Dine-in": dineInTerms,
  Catering: eventTerms,
  "Event Cart": eventTerms,
  "Outdoor Event": eventTerms,
};
const savedGroups = { upcoming: "Today & upcoming", past: "Past orders", undated: "No order date" };
const money = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });
const peso = (cents) => money.format(cents / 100);
const cents = (value) => Math.round((Number(value) || 0) * 100);
const lineGross = (line) => line.unit * Number(line.quantity);
const discountValue = (base, amount, rate) => rate == null ? amount || 0 : Math.round(base * rate / 10000);
const lineDiscount = (line) => Math.max(0, Math.min(lineGross(line), discountValue(lineGross(line), line.discount_cents, line.discount_bps)));
const validDiscountRate = (rate) => rate == null || (rate >= 0 && rate <= 10000);

function DiscountField({ label, amount, rate, maximum, onChange }) {
  const percentage = rate != null;
  return (
    <div className="grid grid-cols-2 gap-3">
      <label className="text-sm font-medium">{label} type
        <select className={field} value={percentage ? "percentage" : "manual"}
          onChange={(event) => onChange(0, event.target.value === "percentage" ? 0 : null)}>
          <option value="manual">Manual (₱)</option>
          <option value="percentage">Percentage (%)</option>
        </select>
      </label>
      <label className="text-sm font-medium">{label} ({percentage ? "%" : "₱"})
        <input className={field} type="number" min="0" max={percentage ? 100 : Math.max(0, maximum) / 100}
          step="0.01" value={(percentage ? rate : amount || 0) / 100}
          onChange={(event) => {
            const value = cents(event.target.value);
            if (percentage) onChange(0, value);
            else onChange(value, null);
          }} />
      </label>
    </div>
  );
}
const key = (name) => String(name || "").trim().toLowerCase();
const details = (names) => names.join(" · ");
const dateFormat = new Intl.DateTimeFormat("en-PH", { dateStyle: "long", timeZone: "UTC" });

function formatDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? "" : dateFormat.format(date);
}

function SortableQuoteLine({ line, disabled, children }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: line.id, disabled });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`relative flex items-start gap-2 bg-white py-2 text-sm ${isDragging ? "z-10 rounded-lg shadow-md" : ""}`}>
      <button ref={setActivatorNodeRef} type="button" disabled={disabled} {...attributes} {...listeners}
        aria-label={`Reorder ${line.name}`} title="Drag to reorder"
        className="touch-none cursor-grab rounded-lg p-2 text-slate-500 hover:bg-slate-100 focus-visible:outline-2 active:cursor-grabbing disabled:opacity-40">
        <GripVertical size={18} aria-hidden="true" />
      </button>
      <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_5rem_auto] items-center gap-3">{children}</div>
    </li>
  );
}

function CustomDishEditor({ onAdd }) {
  const [error, setError] = useState("");

  function addDish(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const name = values.get("dishName").trim();
    if (!name) {
      setError("Enter a dish name.");
      return;
    }
    onAdd({
      id: crypto.randomUUID(),
      name,
      options: [],
      unit: cents(values.get("unitPrice")),
      quantity: Number(values.get("quantity")),
      quantityUnit: values.get("quantityUnit").trim(),
      custom: true,
    });
    setError("");
    form.reset();
  }

  return (
    <form className="space-y-3" onSubmit={addDish}>
      <label className="block text-sm font-medium">Dish name<input className={field} name="dishName" maxLength={120} required /></label>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-sm font-medium">Unit price (₱)<input className={field} name="unitPrice" type="number" min="0" max="9999999.99" step="0.01" required /></label>
        <label className="text-sm font-medium">Quantity<input className={field} name="quantity" type="number" min="1" max="9999" defaultValue="1" required /></label>
      </div>
      <label className="block text-sm font-medium">Quantity unit (optional)
        <input className={field} name="quantityUnit" maxLength={24} placeholder="e.g. trays, servings, pieces" />
      </label>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button className={primary}><Plus size={16} /> Add custom dish</button>
    </form>
  );
}

function ItemEditor({ item, catalog, storeId, onAdd }) {
  const [selection, setSelection] = useState({});
  const [quantity, setQuantity] = useState("1");
  const groupRules = catalog.optionGroupStoreAvailability.filter((row) => String(row.store_id) === storeId);
  const optionRules = catalog.optionSelectionStoreAvailability.filter((row) => String(row.store_id) === storeId);
  const groups = (item.variants || []).flatMap((group, index) => {
    const groupKey = key(group.name || group.groupName || group.label || group.id);
    const rule = groupRules.find((row) => (row.group_key || key(row.group_name)) === groupKey);
    const effectiveGroup = rule ? { ...group, isAvailable: rule.is_available, is_available: rule.is_available } : group;
    if (!isOptionGroupVisibleOn(effectiveGroup, "quotation")) return [];
    const options = (group.options || []).filter((option) => {
      const optionKey = key(option.name || option.label || option.id || option.value);
      const override = optionRules.find((row) => (row.group_key || key(row.group_name)) === groupKey
        && (row.option_key || key(row.option_name)) === optionKey);
      return override ? override.is_available !== false : option.isAvailable !== false && option.is_available !== false;
    });
    return [{ ...group, index, options }];
  });
  const selected = groups.flatMap((group) => (selection[group.index] || []).map((index) => group.options[index]));
  const unit = cents(item.price) + selected.reduce((sum, option) => sum + cents(option.price), 0);
  const valid = Number.isInteger(Number(quantity)) && Number(quantity) >= 1 && Number(quantity) <= 9999
    && groups.every((group) => !group.isRequired || selection[group.index]?.length);

  return (
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      if (!valid) return;
      const selectedOptions = groups.flatMap((group) => (selection[group.index] || []).map((index) => ({
        name: group.options[index].name,
        groupName: group.name,
        groupId: group.id ?? group.index,
      })));
      onAdd({ id: crypto.randomUUID(), menuItemId: item.id, name: item.name, options: selected.map((option) => option.name), selectedOptions, unit, quantity });
    }}>
      {groups.map((group) => {
        const chosen = selection[group.index] || [];
        const max = Math.floor(Number(group.maxSelection ?? group.max_selection ?? group.maxSelections ?? group.max_selections));
        return (
          <fieldset key={group.index} className="space-y-2 rounded-xl border border-slate-200 px-3 pb-3">
            <legend className="px-1 text-sm font-semibold">{group.name}{group.isRequired ? " (required)" : ""}</legend>
            {!group.options.length && <p className="text-sm text-slate-600">No available options.</p>}
            {group.options.map((option, index) => (
              <label key={index} className="flex items-center gap-2 text-sm">
                <input type={group.isMultiSelect || !group.isRequired ? "checkbox" : "radio"}
                  name={`group-${group.index}`} checked={chosen.includes(index)}
                  disabled={group.isMultiSelect && max > 0 && chosen.length >= max && !chosen.includes(index)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    const next = checked ? (group.isMultiSelect ? [...chosen, index] : [index]) : chosen.filter((entry) => entry !== index);
                    setSelection({ ...selection, [group.index]: next });
                  }} />
                <span>{option.name}{cents(option.price) !== 0 && ` (${peso(cents(option.price))})`}</span>
              </label>
            ))}
          </fieldset>
        );
      })}
      <div className="flex flex-wrap items-end gap-3">
        <label className="w-24 text-sm font-medium">Quantity<input className={field} type="number" min="1" max="9999" value={quantity} onChange={(event) => setQuantity(event.target.value)} /></label>
        <button className={primary} disabled={!valid}><Plus size={16} /> Add item · {peso(unit)} each</button>
      </div>
    </form>
  );
}

function formatOrderTime(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/.exec(value || "");
  if (!match) return "";
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"} PHT`;
}

function Quote({ customer, branch, orderDate, orderTime, fulfillment, deliveryAddress, lines, notes, subtotal, itemDiscounts, orderDiscount, discountBps, total }) {
  const displayTime = formatOrderTime(orderTime);
  return (
    <article className={styles.quote} aria-label="Customer quotation preview">
      <header>
        <h2>Advance Order Quotation</h2>
        <Image className={styles.logo} src="/images/quotation-logo.png" width={1100} height={262} alt="JUJA Brew & Bites" unoptimized loading="eager" />
      </header>
      <dl>
        <div><dt>Prepared for</dt><dd>{customer.trim() || "—"}</dd></div>
        <div><dt>Branch</dt><dd>{branch || "—"}</dd></div>
        <div><dt>Order date</dt><dd>{formatDate(orderDate) || "—"}{displayTime && ` · ${displayTime}`}</dd></div>
        <div><dt>Fulfillment</dt><dd>{fulfillment}</dd></div>
        {fulfillment === "Delivery" && deliveryAddress && (
          <div className="col-span-full"><dt>Delivery address</dt><dd className="whitespace-pre-wrap">{deliveryAddress}</dd></div>
        )}
      </dl>
      {lines.length ? (
        <table>
          <thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Unit price</th><th scope="col">Amount</th></tr></thead>
          <tbody>{lines.map((line) => (
            <tr key={line.id}>
              <th scope="row">
                {line.name}
                {line.options.length > 0 && <small>{details(line.options)}</small>}
                {line.note?.trim() && <small className="whitespace-pre-wrap">{line.note.trim()}</small>}
              </th>
              <td>{line.quantity}{line.quantityUnit?.trim() && <small className="whitespace-normal">{line.quantityUnit.trim()}</small>}</td><td>{peso(line.unit)}</td><td>
                {peso(lineGross(line) - lineDiscount(line))}
                {lineDiscount(line) > 0 && <small>−{peso(lineDiscount(line))} discount{line.discount_bps != null && ` (${line.discount_bps / 100}%)`}</small>}
              </td>
            </tr>
          ))}</tbody>
        </table>
      ) : <p>Add items to see them here.</p>}
      {(itemDiscounts > 0 || orderDiscount > 0) && <>
        <p className={styles.total}><span>Subtotal</span><span>{peso(subtotal)}</span></p>
        {itemDiscounts > 0 && <p className={styles.total}><span>Item discounts</span><span>−{peso(itemDiscounts)}</span></p>}
        {orderDiscount > 0 && <p className={styles.total}><span>Order discount{discountBps != null && ` (${discountBps / 100}%)`}</span><span>−{peso(orderDiscount)}</span></p>}
      </>}
      <p className={styles.total}><span>Quotation total</span><strong>{peso(total)}</strong></p>
      {notes.trim() && <p className={styles.notes}>{notes.trim()}</p>}
      <footer>
        {!termsByFulfillment[fulfillment] ? (
          <p>Subject to availability and confirmation by JUJA Brew &amp; Bites.</p>
        ) : (
          <section className={styles.terms} aria-label="Terms and Conditions">
            <p className="font-bold">Terms and Conditions</p>
            <ol className="mt-1 list-decimal space-y-1 pl-5">
              {termsByFulfillment[fulfillment].map((term) => <li key={term}>{term}</li>)}
            </ol>
          </section>
        )}
        <div className={styles.conforme}>
          <p><strong>Conforme</strong></p>
          <p className={styles.signatureLine}>Printed name over signature</p>
        </div>
        <address className={styles.contact}>
          <div>
            <strong>JUJA BREW &amp; BITES</strong>
            <span>36D Visayas Ave., Pasong Tamo, Quezon City</span>
          </div>
          <div>
            <span>09608490607 / 09681721610 / 09399228383</span>
            <span>www.jujabrewandbites.com</span>
          </div>
        </address>
      </footer>
    </article>
  );
}

export default function QuotationsPage() {
  const [catalog, setCatalog] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [customer, setCustomer] = useState("");
  const [storeId, setStoreId] = useState("");
  const [orderDate, setOrderDate] = useState("");
  const [orderTime, setOrderTime] = useState("");
  const [fulfillment, setFulfillment] = useState("Pickup");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [paymentStatus, setPaymentStatus] = useState("pending");
  const [notes, setNotes] = useState("");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [itemId, setItemId] = useState("");
  const [lines, setLines] = useState([]);
  const lineSortSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [discountCents, setDiscountCents] = useState(0);
  const [discountBps, setDiscountBps] = useState(null);
  const [savedQuote, setSavedQuote] = useState(null);
  const [savedBranchName, setSavedBranchName] = useState("");
  const [savedList, setSavedList] = useState(null);
  const [savedPage, setSavedPage] = useState(0);
  const [savedGroup, setSavedGroup] = useState("upcoming");
  const [refreshSaved, setRefreshSaved] = useState(0);
  const [listError, setListError] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [saveError, setSaveError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    getSupabaseClient().auth.getSession()
      .then(({ data, error }) => {
        if (error || !data.session?.access_token) throw new Error("Admin sign-in required.");
        return fetch("/api/menu-data?mode=quotation", {
          headers: { Authorization: `Bearer ${data.session.access_token}` },
          signal: controller.signal,
        });
      })
      .then((response) => {
        if (!response.ok) throw new Error("Unable to load the menu and branches.");
        return response.json();
      })
      .then(setCatalog)
      .catch(() => {
        if (!controller.signal.aborted) setLoadError("Unable to load the menu and branches.");
      });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    const controller = new AbortController();
    const start = savedPage * savedPageSize;
    const today = manilaDate();
    let query = getSupabaseClient().from("advance_order_quotations")
      .select("id, customer, order_date, order_time");
    if (savedGroup === "past") query = query.lt("order_date", today);
    else if (savedGroup === "undated") query = query.is("order_date", null);
    else query = query.gte("order_date", today);
    query.order("order_date", { ascending: true })
      .order("updated_at", { ascending: false })
      .order("id", { ascending: false })
      .range(start, start + savedPageSize)
      .abortSignal(controller.signal)
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        setSavedList(data || []);
        setListError(error ? "Could not load saved quotations." : "");
      });
    return () => controller.abort();
  }, [savedGroup, savedPage, refreshSaved]);

  const branch = catalog?.stores.find((store) => String(store.id) === storeId);
  const matching = (catalog?.items || []).filter((item) =>
    (!category || item.category === category)
    && key(`${item.name} ${item.category || ""}`).includes(key(search)));
  const item = matching.find((entry) => String(entry.id) === itemId);
  const subtotal = lines.reduce((sum, line) => sum + lineGross(line), 0);
  const itemDiscounts = lines.reduce((sum, line) => sum + lineDiscount(line), 0);
  const afterItemDiscounts = subtotal - itemDiscounts;
  const requestedOrderDiscount = discountValue(afterItemDiscounts, discountCents, discountBps);
  const orderDiscount = Math.max(0, Math.min(afterItemDiscounts, requestedOrderDiscount));
  const total = afterItemDiscounts - orderDiscount;
  const validDiscounts = validDiscountRate(discountBps) && requestedOrderDiscount === orderDiscount
    && lines.every((line) => validDiscountRate(line.discount_bps)
      && discountValue(lineGross(line), line.discount_cents, line.discount_bps) === lineDiscount(line));
  const branchName = savedBranchName || branch?.name || "";
  const validLines = lines.every((line) => Number.isInteger(Number(line.quantity)) && Number(line.quantity) >= 1 && Number(line.quantity) <= 9999);
  const validCustomNames = lines.every((line) => !line.custom || Boolean(line.name?.trim()));
  const hasMenuItems = lines.some((line) => !line.custom);
  const canSave = Boolean(customer.trim() && validLines && validCustomNames && validDiscounts && (!orderDate || formatDate(orderDate)));
  const ready = Boolean(canSave && branchName && orderDate && lines.length);
  const address = fulfillment === "Delivery" ? deliveryAddress.trim() : "";
  const quote = { customer, branch: branchName, orderDate, orderTime, fulfillment, deliveryAddress: address, lines, notes, subtotal, itemDiscounts, orderDiscount, discountBps, total };
  const draft = { customer: customer.trim(), store_id: storeId || null, branch_name: branchName || null,
    order_date: orderDate || null, order_time: orderTime || null, fulfillment, payment_status: paymentStatus, notes, lines,
    discount_cents: discountCents, discount_bps: discountBps, delivery_address: address || null };
  const signature = JSON.stringify(draft);
  const dirty = savedQuote
    ? signature !== savedQuote.signature
    : Boolean(customer.trim() || storeId || orderDate || orderTime || notes || lines.length || discountCents || discountBps != null || fulfillment !== "Pickup");

  function showQuote(row) {
    const time = row?.order_time?.slice(0, 5) || "";
    setCustomer(row?.customer || "");
    setStoreId(row?.store_id || "");
    setSavedBranchName(row?.branch_name || "");
    setOrderDate(row?.order_date || "");
    setOrderTime(time);
    setFulfillment(row?.fulfillment || "Pickup");
    setDeliveryAddress(row?.delivery_address || "");
    setPaymentStatus(row?.payment_status === "paid" ? "paid" : "pending");
    setNotes(row?.notes || "");
    setLines(row?.lines || []);
    setDiscountCents(Number(row?.discount_cents || 0));
    setDiscountBps(row?.discount_bps ?? null);
    setSearch("");
    setCategory("");
    setItemId("");
    setSavedQuote(row ? { id: row.id, updatedAt: row.updated_at, signature: JSON.stringify({
      customer: row.customer, store_id: row.store_id, branch_name: row.branch_name,
      order_date: row.order_date, order_time: time || null, fulfillment: row.fulfillment,
      payment_status: row.payment_status === "paid" ? "paid" : "pending", notes: row.notes, lines: row.lines,
      discount_cents: Number(row.discount_cents || 0), discount_bps: row.discount_bps ?? null,
      delivery_address: row.fulfillment === "Delivery" ? row.delivery_address?.trim() || null : null,
    }) } : null);
  }

  function canSwitchQuote() {
    return !busy && (!dirty || window.confirm("Discard unsaved changes to this quotation?"));
  }

  async function openQuote(id) {
    if (!canSwitchQuote()) return;
    setBusy(true);
    setSaveError("");
    setStatus("");
    try {
      const { data, error } = await getSupabaseClient().from("advance_order_quotations").select("*").eq("id", id).single();
      if (error) throw error;
      showQuote(data);
      setStatus("Saved quotation opened.");
    } catch {
      setSaveError("Could not open this quotation. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function saveQuote() {
    if (!canSave || busy) return;
    setBusy(true);
    setSaveError("");
    setStatus("");
    try {
      const table = getSupabaseClient().from("advance_order_quotations");
      const request = savedQuote
        ? table.update(draft).eq("id", savedQuote.id).eq("updated_at", savedQuote.updatedAt)
        : table.insert(draft);
      const { data, error } = await request.select("id, updated_at").maybeSingle();
      if (error) throw error;
      if (!data) {
        setSaveError("This quotation changed since you opened it. Reopen the saved version before updating it.");
        return;
      }
      setSavedQuote({ id: data.id, updatedAt: data.updated_at, signature });
      setStatus("Quotation saved.");
      if (orderDate && orderTime && storeId && window.confirm("Add this advance order to the POS and KDS calendar?")) {
        const { error: calendarError } = await getSupabaseClient().rpc("add_advance_order_quotation_to_calendar", { p_quotation_id: data.id });
        if (calendarError) {
          setSaveError(calendarError.message || "The quotation was saved, but it could not be added to the calendar.");
        } else {
          setStatus("Quotation saved and added to the Advance Order Calendar.");
        }
      }
      setSavedPage(0);
      setRefreshSaved((value) => value + 1);
    } catch {
      setSaveError("Could not save this quotation. Your changes are still here. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5 text-slate-900">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-black">Advance Order Quotations</h1>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondary} disabled={busy} onClick={() => {
            if (!canSwitchQuote()) return;
            showQuote(null);
            setStatus("");
            setSaveError("");
          }}>New quotation</button>
          <button type="button" className={primary} disabled={!canSave || busy || !dirty} onClick={saveQuote}><Save size={16} /> Save quotation</button>
          <button type="button" className={primary} disabled={!ready || busy} onClick={() => window.print()}><Printer size={16} /> Print / Save PDF</button>
        </div>
      </header>
      {status && <p role="status" className="text-sm text-emerald-800">{status}</p>}
      {saveError && <p role="alert" className="text-sm text-red-700">{saveError}</p>}
      <details className={panel}>
        <summary className="cursor-pointer font-bold">Saved quotations</summary>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter saved quotations">
          {Object.entries(savedGroups).map(([group, label]) => (
            <button key={group} type="button" aria-pressed={savedGroup === group}
              className={savedGroup === group ? primary : secondary}
              onClick={() => {
                if (savedGroup === group) return;
                setListError("");
                setSavedList(null);
                setSavedPage(0);
                setSavedGroup(group);
              }}>{label}</button>
          ))}
        </div>
        {listError ? <p role="alert" className="text-sm text-red-700">{listError} <button type="button" className="underline" onClick={() => setRefreshSaved((value) => value + 1)}>Retry</button></p>
          : !savedList ? <p role="status" className="text-sm text-slate-600">Loading quotations…</p>
          : savedList.length ? <ul className="divide-y divide-slate-200">
              {savedList.slice(0, savedPageSize).map((row) => <li key={row.id}>
                <button type="button" disabled={busy} onClick={() => openQuote(row.id)} className="flex w-full flex-wrap justify-between gap-2 py-2 text-left text-sm hover:underline">
                  <span className="font-semibold">{row.customer}{row.id === savedQuote?.id && " (open)"}</span>
                  <span className="text-slate-600">{details([formatDate(row.order_date), formatOrderTime(row.order_time)].filter(Boolean))}</span>
                </button>
              </li>)}
            </ul> : <p className="text-sm text-slate-600">No saved quotations in this group.</p>}
        {(savedPage > 0 || savedList?.length > savedPageSize) && <div className="flex gap-2">
          <button type="button" className={secondary} disabled={savedPage === 0} onClick={() => { setSavedList(null); setSavedPage(savedPage - 1); }}>Previous</button>
          <button type="button" className={secondary} disabled={!(savedList?.length > savedPageSize)} onClick={() => { setSavedList(null); setSavedPage(savedPage + 1); }}>Next</button>
        </div>}
      </details>
      <fieldset disabled={busy} className="min-w-0">
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <div className="min-w-0 space-y-4">
          <section className={panel} aria-labelledby="quote-details">
            <h2 id="quote-details" className="text-base font-bold">Order details</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm font-medium">Customer / company<input className={field} value={customer} maxLength={120} onChange={(event) => setCustomer(event.target.value)} /></label>
              <label className="text-sm font-medium">Branch<select className={field} value={storeId} disabled={hasMenuItems || !catalog} onChange={(event) => { setStoreId(event.target.value); setSavedBranchName(""); setItemId(""); }}>
                <option value="">Select branch</option>
                {storeId && !branch && branchName && <option value={storeId}>{branchName}</option>}
                {catalog?.stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
              </select></label>
              <label className="text-sm font-medium">Order date<input className={field} type="date" value={orderDate} onChange={(event) => setOrderDate(event.target.value)} /></label>
              <label className="text-sm font-medium">Order time (optional)<input className={field} type="time" value={orderTime} onChange={(event) => setOrderTime(event.target.value)} /></label>
              <label className="text-sm font-medium">Fulfillment<select className={field} value={fulfillment} onChange={(event) => setFulfillment(event.target.value)}>
                <option>Pickup</option><option>Delivery</option><option>Dine-in</option><option>Function room</option>
                <option>Catering</option><option>Event Cart</option><option>Outdoor Event</option>
              </select></label>
              {fulfillment === "Delivery" && <label className="text-sm font-medium sm:col-span-2">
                Delivery address
                <textarea className={field} rows={2} maxLength={500} autoComplete="street-address"
                  value={deliveryAddress} onChange={(event) => setDeliveryAddress(event.target.value)} />
              </label>}
              <label className="text-sm font-medium">Payment status<select className={field} value={paymentStatus} onChange={(event) => setPaymentStatus(event.target.value)}>
                <option value="pending">Pending</option><option value="paid">Paid</option>
              </select></label>
            </div>
            {hasMenuItems && <p className="text-xs text-slate-600">Remove the menu items to change the branch.</p>}
            <label className="block text-sm font-medium">Customer-facing notes<textarea className={field} rows={2} maxLength={1500} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
          </section>

          <section className={panel} aria-labelledby="quote-add">
            <h2 id="quote-add" className="text-base font-bold">Add menu items</h2>
            {loadError ? <div role="alert" className="text-sm text-red-700">{loadError} <button type="button" className="font-semibold underline" onClick={() => { setLoadError(""); setAttempt(attempt + 1); }}>Retry</button></div>
              : !catalog ? <p role="status" className="text-sm text-slate-600">Loading menu…</p>
              : <>
                  <label className="block text-sm font-medium">Category<select className={field} value={category} onChange={(event) => { setCategory(event.target.value); setItemId(""); }}>
                    <option value="">All categories</option>
                    {catalog.categories.map((entry) => <option key={entry.id} value={entry.name}>{entry.name}</option>)}
                  </select></label>
                  <label className="block text-sm font-medium">Search menu<input className={field} value={search} onChange={(event) => { setSearch(event.target.value); setItemId(""); }} placeholder="Item name or category" /></label>
                  <label className="block text-sm font-medium">Menu item<select className={field} value={itemId} onChange={(event) => setItemId(event.target.value)}>
                    <option value="">{matching.length ? "Select item" : "No matching menu items"}</option>
                    {matching.map((entry) => <option key={entry.id} value={entry.id}>{details([entry.name, entry.category, entry.is_available === false && "Currently unavailable"].filter(Boolean))}</option>)}
                  </select></label>
                  {item && (branch
                    ? <ItemEditor key={`${storeId}:${itemId}`} item={item} storeId={storeId} catalog={catalog} onAdd={(line) => { setLines((current) => [...current, line]); setItemId(""); }} />
                    : <p className="text-sm text-slate-600">Choose a branch to add this item.</p>)}
                </>}
          </section>

          <details className={panel}>
            <summary className="cursor-pointer font-bold">Add a dish outside the menu</summary>
            <CustomDishEditor onAdd={(line) => setLines((current) => [...current, line])} />
          </details>

          {lines.length > 0 && <section className={panel} aria-labelledby="quote-lines">
            <h2 id="quote-lines" className="text-base font-bold">Quoted items</h2>
            <DndContext id="quoted-items" sensors={lineSortSensors} collisionDetection={closestCenter}
              onDragEnd={({ active, over }) => {
                if (!over || active.id === over.id) return;
                setLines((current) => {
                  const from = current.findIndex((line) => line.id === active.id);
                  const to = current.findIndex((line) => line.id === over.id);
                  return from < 0 || to < 0 ? current : arrayMove(current, from, to);
                });
              }}>
            <SortableContext items={lines.map((line) => line.id)} strategy={verticalListSortingStrategy}>
            <ul className="divide-y divide-slate-200">
              {lines.map((line) => <SortableQuoteLine key={line.id} line={line} disabled={busy || lines.length < 2}>
                <div className="min-w-0 flex-1 break-words">
                  {line.custom ? <label className="block font-semibold">
                    Dish name
                    <input className={field} value={line.name} maxLength={120} required aria-invalid={!line.name.trim()}
                      onChange={(event) => {
                        const name = event.target.value;
                        setLines((current) => current.map((entry) => entry.id === line.id ? { ...entry, name } : entry));
                      }} />
                  </label> : <p className="font-semibold">{line.name}</p>}
                  {line.options.length > 0 && <p className="text-slate-600">{details(line.options)}</p>}
                  <p>{peso(line.unit)} each</p>
                </div>
                <input aria-label={`Quantity for ${line.name}`} className={`${field} max-w-20`} type="number" min="1" max="9999" value={line.quantity} onChange={(event) => {
                  const quantity = event.target.value;
                  setLines((current) => current.map((entry) => entry.id === line.id ? { ...entry, quantity } : entry));
                }} />
                <button type="button" className="rounded-lg p-2 text-red-700 hover:bg-red-50" aria-label={`Remove ${line.name}`} onClick={() => setLines((current) => current.filter((entry) => entry.id !== line.id))}><Trash2 size={16} /></button>
                {line.custom && <label className="col-span-full text-sm font-medium">
                  Quantity unit (optional)
                  <input className={field} aria-label={`Quantity unit for ${line.name}`} maxLength={24}
                    value={line.quantityUnit || ""} onChange={(event) => {
                      const quantityUnit = event.target.value;
                      setLines((current) => current.map((entry) => entry.id === line.id ? { ...entry, quantityUnit } : entry));
                    }} />
                </label>}
                <div className="col-span-full">
                  <DiscountField label="Item discount" amount={line.discount_cents} rate={line.discount_bps} maximum={lineGross(line)}
                    onChange={(discount_cents, discount_bps) => setLines((current) => current.map((entry) =>
                      entry.id === line.id ? { ...entry, discount_cents, discount_bps } : entry))} />
                </div>
                <label className="col-span-full text-sm font-medium">
                  Item note (optional)
                  <textarea className={field} aria-label={`Note for ${line.name}`} rows={2} maxLength={300}
                    value={line.note || ""} onChange={(event) => {
                      const note = event.target.value;
                      setLines((current) => current.map((entry) => entry.id === line.id ? { ...entry, note } : entry));
                    }} />
                </label>
              </SortableQuoteLine>)}
            </ul>
            </SortableContext>
            </DndContext>
            {!validCustomNames && <p role="alert" className="text-sm text-red-700">Enter a name for each custom dish.</p>}
          </section>}
          {(lines.length > 0 || discountCents !== 0 || discountBps != null) && <section className={panel}>
            <DiscountField label="Order discount" amount={discountCents} rate={discountBps} maximum={afterItemDiscounts}
              onChange={(amount, rate) => { setDiscountCents(amount); setDiscountBps(rate); }} />
            <p className="text-xs text-slate-600">Applies after item discounts.</p>
            {!validDiscounts && <p role="alert" className="text-sm text-red-700">Use a percentage from 0 to 100 or a peso amount within the corresponding total.</p>}
          </section>}
        </div>
        <div className="min-w-0 space-y-2">
          <Quote {...quote} />
          {!ready && <p className="text-sm text-slate-600">Enter a customer, branch, order date, and at least one item with a valid quantity to print.</p>}
        </div>
      </div>
      </fieldset>
      {ready && createPortal(<div className={styles.print}><Quote {...quote} /></div>, document.body)}
    </div>
  );
}
