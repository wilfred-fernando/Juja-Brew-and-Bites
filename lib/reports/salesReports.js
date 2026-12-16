import { shiftBusinessDate } from "@/lib/businessDay";
import { enrichReceiptItemRows, receiptItemDetails } from "@/lib/reports/receiptDetails";
import { buildShiftDiscountBreakdown } from "@/lib/posDiscountBreakdown";
import { bookingReceiptLabel } from "@/lib/bookings/posBookingDisplay.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
const MANILA_TZ = "Asia/Manila";

export const REPORT_TABS = [
  { key: "summary", label: "Sales summary" },
  { key: "monthly", label: "Monthly sales report" },
  { key: "noncash", label: "Daily non-cash monitoring" },
  { key: "items", label: "Sales by item" },
  { key: "categories", label: "Sales by category" },
  { key: "employees", label: "Sales by employee" },
  { key: "payments", label: "Sales by payment type" },
  { key: "receipts", label: "Receipts" },
  { key: "modifiers", label: "Sales by modifier" },
  { key: "discounts", label: "Discounts" },
  { key: "taxes", label: "Taxes" },
  { key: "shifts", label: "Shifts" },
  { key: "exports", label: "Export Reports" },
];

export const STATUS_OPTIONS = ["All", "Paid", "Voided", "Refunded", "Cancelled"];
export const ORDER_TYPE_OPTIONS = ["All", "Dine-in", "Takeout", "Delivery", "Function room", "Catering", "Online"];

export function peso(value) {
  return Number(value || 0).toLocaleString("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function number(value) {
  return Number(value || 0).toLocaleString("en-PH", { maximumFractionDigits: 2 });
}

function pad(value) {
  return String(value).padStart(2, "0");
}

export function manilaDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: MANILA_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function displayDateTime(value) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: MANILA_TZ,
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

export function displayDate(value) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: MANILA_TZ,
    year: "numeric",
    month: "short",
    day: "2-digit",
  }).format(new Date(`${value}T00:00:00+08:00`));
}

export function addDays(value, days) {
  const date = new Date(`${value}T00:00:00+08:00`);
  date.setUTCDate(date.getUTCDate() + days);
  return manilaDate(date);
}

export function daysBetween(start, end) {
  const from = new Date(`${start}T00:00:00+08:00`);
  const to = new Date(`${end}T00:00:00+08:00`);
  return Math.max(1, Math.round((to - from) / DAY_MS) + 1);
}

export function dateRange(start, end) {
  const length = Math.min(daysBetween(start, end), 370);
  return Array.from({ length }, (_, index) => addDays(start, index));
}

export function defaultFilters() {
  const today = manilaDate();
  return {
    preset: "today",
    startDate: today,
    endDate: today,
    branchId: "All",
    paymentMethod: "All",
    orderType: "All",
    cashierId: "All",
    status: "All",
    categoryId: "All",
    productId: "All",
  };
}

export function rangeFromPreset(preset) {
  const today = manilaDate();
  const date = new Date(`${today}T00:00:00+08:00`);
  const day = date.getUTCDay();
  const mondayOffset = day === 0 ? -6 : 1 - day;
  const firstOfMonth = `${today.slice(0, 8)}01`;
  const year = today.slice(0, 4);
  const lastMonthDate = new Date(`${firstOfMonth}T00:00:00+08:00`);
  lastMonthDate.setUTCDate(0);
  const lastMonthEnd = manilaDate(lastMonthDate);
  const lastMonthStart = `${lastMonthEnd.slice(0, 8)}01`;

  if (preset === "yesterday") return { startDate: addDays(today, -1), endDate: addDays(today, -1) };
  if (preset === "this_week") return { startDate: addDays(today, mondayOffset), endDate: addDays(today, mondayOffset + 6) };
  if (preset === "last_week") return { startDate: addDays(today, mondayOffset - 7), endDate: addDays(today, mondayOffset - 1) };
  if (preset === "this_month") {
    const end = new Date(`${firstOfMonth}T00:00:00+08:00`);
    end.setUTCMonth(end.getUTCMonth() + 1);
    end.setUTCDate(0);
    return { startDate: firstOfMonth, endDate: manilaDate(end) };
  }
  if (preset === "last_month") return { startDate: lastMonthStart, endDate: lastMonthEnd };
  if (preset === "last_7_days") return { startDate: addDays(today, -6), endDate: today };
  if (preset === "last_30_days") return { startDate: addDays(today, -29), endDate: today };
  if (preset === "this_year") return { startDate: `${year}-01-01`, endDate: `${year}-12-31` };
  return { startDate: today, endDate: today };
}

export function previousRange(startDate, endDate) {
  const length = daysBetween(startDate, endDate);
  const end = addDays(startDate, -1);
  return { startDate: addDays(end, -(length - 1)), endDate: end };
}

function firstText(row, fields, fallback = "") {
  for (const field of fields) {
    const value = row?.[field];
    if (value !== null && value !== undefined && String(value).trim() !== "") return String(value).trim();
  }
  return fallback;
}

function firstNumber(row, fields, fallback = 0) {
  for (const field of fields) {
    const value = row?.[field];
    if (value !== null && value !== undefined && value !== "") {
      const numeric = Number(value);
      if (Number.isFinite(numeric)) return numeric;
    }
  }
  return fallback;
}

function isCompletedStatus(status) {
  return ["closed", "completed", "complete", "paid", "delivered"].includes(String(status || "").toLowerCase());
}

function isSaleStatus(status) {
  return ["Paid", "Partial Refund"].includes(String(status || ""));
}

function isRefundOrVoid(row) {
  const status = `${row?.status || ""} ${row?.payment_status || ""}`.toLowerCase();
  return Boolean(row?.voided_at || row?.refunded_at || status.includes("refund") || status.includes("void"));
}

function isPartialRefund(row) {
  const status = `${row?.status || ""} ${row?.payment_status || ""}`.toLowerCase();
  const total = Math.abs(firstNumber(row, ["net_amount", "total", "net_sales", "subtotal"], 0));
  const refund = Math.abs(firstNumber(row, ["refund_amount", "refund", "refunds"], 0));
  return status.includes("partial_refund") || status.includes("partial refund") || (refund > 0 && (!total || refund < total));
}

function isFullRefundOrVoid(row) {
  const status = `${row?.status || ""} ${row?.payment_status || ""}`.toLowerCase();
  if (isPartialRefund(row)) return false;
  return Boolean(row?.voided_at || status.includes("void") || status.includes("refund") || row?.refunded_at);
}

function paymentLabel(value) {
  const text = String(value || "").trim();
  if (!text) return "Other";
  if (/\s+\+\s+/.test(text)) return text;
  const upper = text.toUpperCase();
  if (upper.includes("GCASH")) return "GCash";
  if (upper.includes("QRPH")) return "QRPH";
  if (upper.includes("CARD")) return "Card";
  if (upper.includes("MAYA")) return "Maya";
  if (upper.includes("GRAB DINE")) return "Grab Dine Out";
  if (upper.includes("GRAB")) return "GrabFood";
  if (upper.includes("PANDA") || upper.includes("FOODPANDA")) return "Foodpanda";
  if (upper.includes("BANK")) return "Bank Transfer";
  if (upper.includes("CASH")) return "Cash";
  return text;
}

function parsePaymentAmountText(value) {
  const amount = Number(String(value || "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(amount) ? amount : 0;
}

function normalizedPaymentMethod(value) {
  return paymentLabel(value);
}

function salesPaymentSplitEntries(rawSplits, paymentMethod, fallbackAmount = 0) {
  const fromJson = Array.isArray(rawSplits)
    ? rawSplits
        .map((entry) => ({
          method: normalizedPaymentMethod(entry.method || entry.payment_method || entry.type || entry.name),
          amount: Number(entry.amount || entry.value || 0),
        }))
        .filter((entry) => entry.method && entry.amount > 0)
    : [];
  if (fromJson.length > 0) return fromJson;

  const label = String(paymentMethod || "").trim();
  if (!label) return [];
  const parts = label.split(/\s+\+\s+/);
  if (parts.length > 1) {
    const parsed = parts
      .map((part) => {
        const match = part.match(/^(.+?)\s+([₱P]?\s*[\d,]+(?:\.\d{1,2})?)$/i);
        return match ? { method: normalizedPaymentMethod(match[1]), amount: parsePaymentAmountText(match[2]) } : null;
      })
      .filter((entry) => entry?.method && entry.amount > 0);
    if (parsed.length > 0) return parsed;
  }
  return [{ method: normalizedPaymentMethod(label), amount: Number(fallbackAmount || 0) }];
}

function paymentKey(value) {
  return String(value || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
}

function orderTypeLabel(row, source) {
  if (source === "Web") {
    const dining = firstText(row, ["dining_option"], "Online");
    if (dining.toLowerCase().includes("delivery")) return "Delivery";
    if (dining.toLowerCase().includes("dine")) return "Dine-in";
    return "Online";
  }
  const text = firstText(row, ["order_type", "dining_option"], "Takeout");
  const lower = text.toLowerCase();
  if (/^vip booking(?:\s|$)/i.test(text)) return bookingReceiptLabel({ ...row, description: text });
  if (lower.includes("delivery")) return "Delivery";
  if (lower.includes("dine")) return "Dine-in";
  if (lower.includes("function")) return "Function room";
  if (lower.includes("cater")) return "Catering";
  if (lower.includes("web") || lower.includes("online")) return "Online";
  return text || "Takeout";
}

function businessDate(value, storeId, shiftRecords = []) {
  if (!value) return manilaDate();
  return shiftBusinessDate(value, storeId, shiftRecords);
}

function receiptNumber(row, source) {
  const explicit = firstText(row, ["order_number", "receipt_number", "reference_no"]);
  if (explicit) return explicit;
  const id = String(row?.id || "");
  return source === "Web" ? `WEB-${id.slice(0, 8).toUpperCase()}` : id.slice(0, 12);
}

function getWebItems(order) {
  if (Array.isArray(order?.items)) return order.items;
  if (typeof order?.items === "string") {
    try {
      const parsed = JSON.parse(order.items);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function itemQty(item) {
  return Number(item?.quantity ?? item?.qty ?? 1) || 1;
}

function itemTotal(item) {
  const qty = itemQty(item);
  return firstNumber(item, ["line_total", "net_amount", "total", "subtotal"], Number(item?.unitPrice || item?.unit_price || item?.price || 0) * qty);
}

export function deduplicateReportRows(rows = []) {
  const byId = new Map();
  for (const row of rows) {
    // The report loader supplies archive rows first, followed by live rows.
    // Replace the full archived record with its live copy, including refunds.
    // Rows without IDs remain distinct; product names are not row identities.
    const id = row.id == null ? "" : String(row.id).trim();
    byId.set(id || Symbol(), row);
  }
  return [...byId.values()];
}

export function normalizeSalesData({ orders = [], orderItems = [], webOrders = [], menuItems = [], profiles = [], stores = [], shiftRecords = [], loyaltyMembers = [] }) {
  orders = deduplicateReportRows(orders);
  orderItems = deduplicateReportRows(orderItems);
  webOrders = deduplicateReportRows(webOrders);
  shiftRecords = deduplicateReportRows(shiftRecords);
  const menuById = new Map(menuItems.map((item) => [String(item.id), item]));
  const webOrderById = new Map(webOrders.map((order) => [String(order.id), order]));
  const webOrderByReceipt = new Map(
    webOrders
      .filter((order) => firstText(order, ["receipt_number", "order_number"]))
      .map((order) => [firstText(order, ["receipt_number", "order_number"]), order])
  );
  const convertedWebOrderIds = new Set(
    orders.map((order) => firstText(order, ["source_web_order_id"])).filter(Boolean)
  );
  const posReceiptNumbers = new Set(
    orders.map((order) => firstText(order, ["receipt_number", "order_number"])).filter(Boolean)
  );
  const standaloneCompletedWebOrders = webOrders.filter((order) => {
    if (!isCompletedStatus(order.status)) return false;
    if (convertedWebOrderIds.has(String(order.id))) return false;
    const receipt = firstText(order, ["receipt_number", "order_number"]);
    return !receipt || !posReceiptNumbers.has(receipt);
  });
  const itemsByOrder = new Map();
  orderItems.forEach((item) => {
    const key = String(item.order_id || "");
    if (!itemsByOrder.has(key)) itemsByOrder.set(key, []);
    itemsByOrder.get(key).push(item);
  });

  const profileById = new Map(profiles.map((profile) => [String(profile.id), profile]));
  const storeById = new Map(stores.map((store) => [String(store.id), store]));
  const loyaltyById = new Map(loyaltyMembers.map((member) => [String(member.id), member]));

  const normalizeOrder = (row, source) => {
    const total = firstNumber(row, ["net_amount", "total", "net_sales", "subtotal"], 0);
    const discount = Math.max(
      firstNumber(row, ["discount_amount"], 0),
      firstNumber(row, ["discount"], 0),
      firstNumber(row, ["discounts"], 0)
    );
    const gross = firstNumber(row, ["gross_amount", "gross_sales", "subtotal"], total + discount);
    const refund = firstNumber(row, ["refund_amount", "refund", "refunds"], isFullRefundOrVoid(row) ? total : 0);
    const excessAdvanceRefund = Number(row.source_metadata?.reservation_excess_refund || 0);
    const net = excessAdvanceRefund > 0 ? gross - discount - refund : Math.max(0, gross - discount - refund);
    const cashierId = firstText(row, ["cashier_id", "created_by", "user_id"]);
    const profile = profileById.get(cashierId);
    const storeId = firstText(row, ["store_id", "branch_id"]);
    const store = storeById.get(storeId);
    const linkedCustomerId = firstText(row, ["loyalty_member_id", "customer_id"]);
    const linkedCustomer = loyaltyById.get(linkedCustomerId);
    const linkedCustomerName = firstText(linkedCustomer, ["customer_name", "name", "full_name"]);
    const linkedCustomerCode = firstText(linkedCustomer, ["customer_code", "Customer ID", "code"]);
    const linkedCustomerPhone = firstText(linkedCustomer, ["Phone", "phone", "contact_number", "customer_contact"]);
    const linkedAvailablePoints = firstNumber(linkedCustomer, ["Available points", "available_points"], null);
    const linkedPointsBalance = firstNumber(linkedCustomer, ["Points balance", "points_balance"], null);
    const status = row?.voided_at
      ? "Voided"
      : isPartialRefund(row)
        ? "Partial Refund"
        : isFullRefundOrVoid(row)
          ? "Refunded"
          : isCompletedStatus(row?.status)
            ? "Paid"
            : (row?.status || "Paid");
    const rawPaymentMethod = row.payment_method || row.payment_type;
    const paymentMethod = excessAdvanceRefund > 0 ? "Cash" : paymentLabel(rawPaymentMethod);
    const paymentSplits = excessAdvanceRefund > 0 ? [{ method: "Cash", amount: excessAdvanceRefund }] : salesPaymentSplitEntries(row?.source_metadata?.payment_splits, rawPaymentMethod, net);
    const linkedWebOrder = source === "POS"
      ? webOrderById.get(firstText(row, ["source_web_order_id"]))
        || webOrderByReceipt.get(receiptNumber(row, source))
      : null;
    const createdAt = linkedWebOrder?.created_at || row.paid_at || row.created_at;
    const salesAt = row.paid_at || row.completed_at || row.created_at;
    const refundedAt = [row.refunded_at, ...(source === "POS" ? itemsByOrder.get(String(row.id)) || [] : []).map((item) => item.refunded_at)]
      .filter((value) => value && Number.isFinite(Date.parse(value)))
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0] || null;

    return {
      id: row.id,
      source,
      createdAt,
      salesAt,
      refundedAt,
      receiptAt: refundedAt || createdAt,
      date: businessDate(salesAt, storeId, shiftRecords),
      orderNumber: receiptNumber(row, source),
      customerName: linkedCustomerName || firstText(row, ["customer_name", "customer"], source === "Web" ? "Web customer" : "Walk-in"),
      customerCode: linkedCustomerCode || firstText(row, ["customer_code"]),
      customerPhone: linkedCustomerPhone || firstText(row, ["customer_phone", "phone", "contact_number"]),
      customerAvailablePoints: linkedAvailablePoints,
      customerPointsBalance: linkedPointsBalance,
      orderType: orderTypeLabel(row, source),
      paymentMethod,
      paymentSplits,
      gross,
      discount,
      refund,
      net,
      loyaltyPointsAwarded: firstNumber(row, ["loyalty_points_awarded", "points_earned", "loyalty_points"], null),
      cashierId: cashierId || (source === "Web" ? "WEB" : "UNASSIGNED"),
      cashierName: profile?.full_name || firstText(row, ["cashier_name"], source === "Web" ? "Web order" : "Unassigned"),
      storeId: storeId || "MAIN",
      storeName: store?.name || storeId || "Main store",
      status,
      raw: row,
    };
  };

  const sales = [
    ...orders.map((order) => normalizeOrder(order, "POS")),
    ...standaloneCompletedWebOrders.map((order) => normalizeOrder(order, "Web")),
  ];

  const lineItems = [];
  orders.forEach((order) => {
    const normalized = sales.find((row) => row.id === order.id && row.source === "POS");
    enrichReceiptItemRows(itemsByOrder.get(String(order.id)) || [], order.items).forEach((item) => {
      const menu = menuById.get(String(item.menu_item_id || ""));
      const qty = itemQty(item);
      const gross = firstNumber(item, ["gross_amount", "line_total"], itemTotal(item));
      const discount = firstNumber(item, ["discount_amount"], 0);
      const itemNet = firstNumber(item, ["net_amount", "line_total"], gross - discount);
      const parentRefunded = normalized?.status === "Refunded" || normalized?.status === "Voided";
      const itemRefund = firstNumber(item, ["refund_amount"], isRefundOrVoid(item) || parentRefunded ? itemNet : 0);
      const itemStatus = isRefundOrVoid(item) || parentRefunded ? "Refunded" : normalized?.status;
      const itemNetAfterRefund = Math.max(0, itemNet - itemRefund);
      lineItems.push({
        id: item.id,
        orderId: order.id,
        source: "POS",
        date: normalized?.date,
        orderNumber: normalized?.orderNumber,
        itemId: String(item.menu_item_id || item.id || item.name),
        itemName: firstText(item, ["item_name", "name"], "Item"),
        category: firstText(item, ["category_name", "category"], menu?.category || "Uncategorized"),
        quantity: itemNetAfterRefund > 0 ? qty : 0,
        unitPrice: firstNumber(item, ["unit_price"], qty ? itemNet / qty : itemNet),
        gross,
        discount,
        net: itemNetAfterRefund,
        refund: itemRefund,
        ...receiptItemDetails(item),
        orderType: normalized?.orderType,
        storeId: normalized?.storeId,
        storeName: normalized?.storeName,
        status: itemStatus,
      });
    });
  });

  standaloneCompletedWebOrders.forEach((order) => {
    const normalized = sales.find((row) => row.id === order.id && row.source === "Web");
    getWebItems(order).forEach((item, index) => {
      const menu = menuById.get(String(item.id || item.menu_item_id || ""));
      const qty = itemQty(item);
      const net = firstNumber(item, ["net_amount", "line_total"], itemTotal(item));
      const discount = firstNumber(item, ["discount_amount", "discountAmount"], 0);
      lineItems.push({
        id: `${order.id}-${index}`,
        orderId: order.id,
        source: "Web",
        date: normalized?.date,
        orderNumber: normalized?.orderNumber,
        itemId: String(item.id || item.menu_item_id || item.name || index),
        itemName: firstText(item, ["item_name", "name", "title"], "Item"),
        category: firstText(item, ["category_name", "category"], menu?.category || "Web Orders"),
        quantity: qty,
        unitPrice: qty ? net / qty : net,
        gross: firstNumber(item, ["gross_amount"], net + discount),
        discount,
        net,
        ...receiptItemDetails(item),
        orderType: normalized?.orderType,
        storeId: normalized?.storeId,
        storeName: normalized?.storeName,
        status: normalized?.status,
      });
    });
  });

  return { sales, lineItems, shiftRecords };
}

function matches(value, selected) {
  return selected === "All" || !selected || String(value) === String(selected);
}

export function applyFilters({ sales, lineItems }, filters) {
  const salesRows = sales.filter((row) => {
    if (row.date < filters.startDate || row.date > filters.endDate) return false;
    if (!matches(row.storeId, filters.branchId)) return false;
    if (!matches(row.paymentMethod, filters.paymentMethod)) return false;
    if (!matches(row.orderType, filters.orderType)) return false;
    if (!matches(row.cashierId, filters.cashierId)) return false;
    if (!matches(row.status, filters.status)) return false;
    return true;
  });

  const orderIds = new Set(salesRows.map((row) => String(row.orderKey || row.id)));
  const lineRows = lineItems.filter((row) => {
    if (!orderIds.has(String(row.orderId))) return false;
    if (!matches(row.category, filters.categoryId)) return false;
    if (!matches(row.itemId, filters.productId)) return false;
    return true;
  });

  return { sales: salesRows, lineItems: lineRows };
}

export function getSalesSummary(rows) {
  const summary = rows.reduce(
    (acc, row) => {
      const key = paymentKey(row.paymentMethod);
      return {
        gross: acc.gross + row.gross,
        discount: acc.discount + row.discount,
        refund: acc.refund + row.refund,
        net: acc.net + row.net,
        orders: acc.orders + (isSaleStatus(row.status) ? (row.orderCount || 1) : 0),
        cash: acc.cash + (key === "cash" ? row.net : 0),
        gcash: acc.gcash + (key === "gcash" ? row.net : 0),
        qrph: acc.qrph + (key === "qrph" ? row.net : 0),
        card: acc.card + (key === "card" ? row.net : 0),
        online: acc.online + (["grabfood", "foodpanda", "panda", "online", "grabdineout"].includes(key) || row.source === "Web" ? row.net : 0),
      };
    },
    { gross: 0, discount: 0, refund: 0, net: 0, orders: 0, cash: 0, gcash: 0, qrph: 0, card: 0, online: 0 }
  );
  return { ...summary, averageOrderValue: summary.orders ? summary.net / summary.orders : 0 };
}

export function getSalesTrend(rows, startDate, endDate) {
  const map = new Map(dateRange(startDate, endDate).map((date) => [date, { date, gross: 0, discount: 0, refund: 0, net: 0, orders: 0 }]));
  rows.forEach((row) => {
    const current = map.get(row.date) || { date: row.date, gross: 0, discount: 0, refund: 0, net: 0, orders: 0 };
    current.gross += row.gross;
    current.discount += row.discount;
    current.refund += row.refund;
    current.net += row.net;
    current.orders += row.orderCount || 1;
    map.set(row.date, current);
  });
  return Array.from(map.values());
}

export function getHourlySales(rows) {
  const map = new Map(Array.from({ length: 24 }, (_, hour) => [hour, { hour: `${pad(hour)}:00`, net: 0, orders: 0 }]));
  rows.forEach((row) => {
    const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: MANILA_TZ, hour: "numeric", hour12: false }).format(new Date(row.salesAt || row.createdAt)));
    const current = map.get(hour) || { hour: `${pad(hour)}:00`, net: 0, orders: 0 };
    current.net += row.net;
    current.orders += 1;
    map.set(hour, current);
  });
  return Array.from(map.values());
}

export function getProductSalesReport(lineItems, totalNet = 0) {
  const map = new Map();
  lineItems.forEach((item) => {
    const key = item.itemId || item.itemName;
    const row = map.get(key) || {
      productId: key,
      productName: item.itemName,
      category: item.category,
      quantity: 0,
      gross: 0,
      discount: 0,
      net: 0,
    };
    row.quantity += item.quantity;
    row.gross += item.gross;
    row.discount += item.discount;
    row.net += item.net;
    map.set(key, row);
  });
  return Array.from(map.values())
    .map((row) => ({
      ...row,
      averageSellingPrice: row.quantity ? row.net / row.quantity : 0,
      share: totalNet ? (row.net / totalNet) * 100 : 0,
    }))
    .sort((a, b) => b.net - a.net);
}

export function getCategorySalesReport(lineItems, totalNet = 0) {
  const orderSets = new Map();
  const map = new Map();
  lineItems.forEach((item) => {
    const key = item.category || "Uncategorized";
    const row = map.get(key) || { category: key, quantity: 0, gross: 0, net: 0, orderCount: 0 };
    row.quantity += item.quantity;
    row.gross += item.gross;
    row.net += item.net;
    map.set(key, row);
    if (!orderSets.has(key)) orderSets.set(key, new Set());
    orderSets.get(key).add(item.orderId);
  });
  return Array.from(map.values())
    .map((row) => ({ ...row, orderCount: orderSets.get(row.category)?.size || 0, share: totalNet ? (row.net / totalNet) * 100 : 0 }))
    .sort((a, b) => b.net - a.net);
}

export function getPaymentReport(rows, totalNet = 0) {
  const map = new Map();
  rows.forEach((row) => {
    const splits = Array.isArray(row.paymentSplits) && row.paymentSplits.length > 0
      ? row.paymentSplits
      : salesPaymentSplitEntries(null, row.paymentMethod, row.net);
    const splitTotal = splits.reduce((sum, split) => sum + Number(split.amount || 0), 0) || row.net || 1;
    splits.forEach((split) => {
      const key = split.method || "Other";
      const ratio = splitTotal ? Number(split.amount || 0) / splitTotal : 1 / splits.length;
      const current = map.get(key) || { paymentMethod: key, transactions: 0, gross: 0, discounts: 0, refunds: 0, net: 0, refundTransactions: 0 };
      current.transactions += isSaleStatus(row.status) ? (row.orderCount || 1) : 0;
      current.refundTransactions += row.status === "Refunded" || row.status === "Voided" ? (row.orderCount || 1) : 0;
      current.gross += row.gross * ratio;
      current.discounts += row.discount * ratio;
      current.refunds += row.refund * ratio;
      current.net += row.net * ratio;
      map.set(key, current);
    });
  });
  return Array.from(map.values()).map((row) => ({ ...row, share: totalNet ? (row.net / totalNet) * 100 : 0 })).sort((a, b) => b.net - a.net);
}

export function getDiscountReport(rows) {
  const map = new Map();
  rows.filter((row) => row.discount > 0).forEach((row) => {
    const breakdown = row.raw?.source_metadata?.admin_receipt_discount
      ? buildShiftDiscountBreakdown([row])
      : [{ label: row.raw?.discount_type || row.raw?.voucher_code || row.raw?.applied_voucher_code || "Manual / POS Discount", amount: row.discount }];
    breakdown.forEach(({ label, amount }) => {
      const current = map.get(label) || { discountType: label, uses: 0, discountAmount: 0, beforeDiscount: 0, afterDiscount: 0 };
      current.uses += 1;
      current.discountAmount += amount;
      current.beforeDiscount += row.gross * amount / row.discount;
      current.afterDiscount += row.net * amount / row.discount;
      map.set(label, current);
    });
  });
  return Array.from(map.values()).sort((a, b) => b.discountAmount - a.discountAmount);
}

export function getCashierReport(rows) {
  const map = new Map();
  rows.forEach((row) => {
    const key = row.cashierId || row.cashierName;
    const current = map.get(key) || {
      cashierId: key,
      cashierName: row.cashierName,
      orders: 0,
      gross: 0,
      discounts: 0,
      refunds: 0,
      net: 0,
      payments: {},
    };
    current.orders += isSaleStatus(row.status) ? (row.orderCount || 1) : 0;
    current.gross += row.gross;
    current.discounts += row.discount;
    current.refunds += row.refund;
    current.net += row.net;
    const splits = Array.isArray(row.paymentSplits) && row.paymentSplits.length > 0
      ? row.paymentSplits
      : salesPaymentSplitEntries(null, row.paymentMethod, row.net);
    const splitTotal = splits.reduce((sum, split) => sum + Number(split.amount || 0), 0) || row.net || 1;
    splits.forEach((split) => {
      const key = split.method || "Other";
      const ratio = splitTotal ? Number(split.amount || 0) / splitTotal : 1 / splits.length;
      current.payments[key] = (current.payments[key] || 0) + row.net * ratio;
    });
    map.set(key, current);
  });
  return Array.from(map.values())
    .map((row) => ({ ...row, averageOrderValue: row.orders ? row.net / row.orders : 0, paymentBreakdown: Object.entries(row.payments).map(([k, v]) => `${k}: ${peso(v)}`).join(" | ") }))
    .sort((a, b) => b.net - a.net);
}

export function getVoidRefundReport(rows) {
  return rows
    .filter((row) => row.status === "Voided" || row.status === "Refunded" || row.refund > 0)
    .map((row) => ({
      dateTime: displayDateTime(row.refundedAt || row.raw?.voided_at || row.createdAt),
      orderNumber: row.orderNumber,
      originalAmount: row.gross,
      amount: row.refund || row.net,
      reason: row.raw?.void_reason || row.raw?.refund_reason || "No reason recorded",
      processedBy: row.cashierName,
      status: row.status,
      notes: row.raw?.notes || row.raw?.payment_review_note || "",
    }));
}

export function uniqueOptions(rows, valueField, labelField = valueField) {
  const map = new Map();
  rows.forEach((row) => {
    const value = row[valueField];
    if (!value || map.has(value)) return;
    map.set(value, row[labelField] || value);
  });
  return Array.from(map.entries()).map(([value, label]) => ({ value, label })).sort((a, b) => String(a.label).localeCompare(String(b.label)));
}
