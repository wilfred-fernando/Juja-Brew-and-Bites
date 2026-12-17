import { randomUUID } from "node:crypto";
import { GIFT_CERTIFICATE_PAYMENT_BRANCHES as branches } from "@/lib/giftCertificatePaymentQr";
import { isOptionGroupVisibleOn } from "@/lib/menuVisibility";
import { isPromoMenuItem } from "@/lib/menuPromos";
import { withBranchMenuAvailability, isMenuItemAvailableAtBranch } from "@/lib/menuAvailability.mjs";
import { storeOrderingStatusMessage } from "@/lib/storeOrderingStatus";
import { uploadR2Object } from "@/lib/storage/r2";

const PORTAL = "https://customer.jujabrewandbites.com";
const MENU = "https://www.jujabrewandbites.com/menu";
const PREFIX = "JUJA_FOOD:";
const PICKUP_TYPES = { pickup: "TAKEOUT", "self pickup": "TAKEOUT", "dine-in": "DINEIN", delivery: "DELIVERY" };
const ORDER_INTENT = /^(?:order(?: now| online| food)?|(?:pa[ -]?)?order po|pa[ -]?order|mag[ -]?order(?: po)?)[.!?]*$|\b(?:how (?:do|can) i order|how to order|(?:i (?:want|would like) to|can i|may i) (?:place an order|order)|paano (?:po )?(?:mag[ -]?order|umorder)|gusto ko(?:ng| po)? (?:mag[ -]?order|umorder))\b/i;
const branchById = new Map(branches.map(branch => [branch.id, branch]));
const money = cents => `₱${(cents / 100).toFixed(2)}`;
const key = value => String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const reply = (title, payload) => ({ content_type: "text", title, payload });
const cartHelp = `Send one item per line using quantity, menu item, and any options separated by |.\nExample: 2 x Item Name | Large\nMenu: ${MENU}`;
const draftQuery = (admin, input) => admin.from("messenger_order_drafts")
  .select("*").eq("page_id", input.pageId).eq("psid", input.psid);

class OrderInputError extends Error {}

export async function getMessengerOrderTurn(admin, input) {
  if (!input.pageId || (!input.text && !input.payload && !input.attachments?.length)) return null;
  const action = input.payload.startsWith(PREFIX) ? input.payload.slice(PREFIX.length) : "";
  const wantsOrder = input.payload === "ORDER" || ORDER_INTENT.test(input.text);
  const starts = action === "start" || /^(?:order here|order with jujabot)$/i.test(input.text);
  const { data: draft, error } = await draftQuery(admin, input).maybeSingle();
  if (error?.code === "PGRST205") return null;
  if (error) throw error;
  const active = draft && draft.expires_at > new Date().toISOString() && draft.step !== "completed";
  if (active && draft.step === "offer" && !action && !starts && !wantsOrder
      && !/^(?:(?:option )?[12]|cancel)$/i.test(input.text)) return null;
  return active || action || wantsOrder || starts ? { draft, active, action, wantsOrder, starts } : null;
}

async function save(admin, input, previous, step, details) {
  const data = {
    page_id: input.pageId,
    psid: input.psid,
    version: randomUUID(),
    step,
    details,
    expires_at: new Date(Date.now() + (step === "proof" ? 1440 : 30) * 60000).toISOString(),
  };
  const table = admin.from("messenger_order_drafts");
  const write = previous
    ? table.update(data).eq("page_id", input.pageId).eq("psid", input.psid).eq("version", previous.version).eq("step", previous.step)
    : table.insert(data);
  const { data: saved, error } = await write.select("*").maybeSingle();
  if (error?.code === "23505") return null;
  if (error) throw error;
  return saved;
}

function offer() {
  return {
    text: `You can order two ways:\n1. Order in the customer portal: ${PORTAL}\n2. Order here with JujaBot and pay via QRPH. Tap “Order here” or type 2 to start.`,
    quick_replies: [reply("Order here", PREFIX + "start")],
  };
}

function prompt(draft) {
  const { step, details } = draft;
  const choose = (title, action) => reply(title, `${PREFIX}${draft.version}:${action}`);
  switch (step) {
    case "offer":
      return offer();
    case "branch":
      return { text: "Which branch would you like to order from?", quick_replies: branches.map(b => choose(b.name, b.id)) };
    case "fulfillment":
      return { text: "How would you like to receive your order?", quick_replies: ["Pickup", "Dine-in", "Delivery"].map(x => choose(x, x.toLowerCase())) };
    case "address":
      return { text: "Please send your complete delivery address, including a nearby landmark if available." };
    case "contact":
      return { text: "Please send your name and contact number separated by |. Example: Juan Dela Cruz | 09123456789" };
    case "cart":
      return { text: cartHelp };
    case "review": {
      const lines = details.items.map(item => `${item.quantity} × ${item.name}${item.variantDetails ? ` (${item.variantDetails})` : ""} · ${money(Math.round(item.unitPrice * 100) * item.quantity)}`);
      const delivery = details.fulfillment === "DELIVERY" ? "\nDelivery availability and any delivery fee will be confirmed by the store." : "";
      return {
        text: `${branchById.get(details.storeId).name} · ${details.fulfillment}\n${lines.join("\n")}\nFood and drink total: ${money(Math.round(details.total * 100))}${delivery}\nConfirm to get the QRPH code.`,
        quick_replies: [choose("Confirm order", "confirm"), choose("Edit items", "edit"), choose("Cancel order", "cancel")],
      };
    }
    case "proof":
      return { text: `Please pay ${money(Math.round(details.total * 100))} using the ${branchById.get(details.storeId).name} QRPH code below. Send the payment screenshot here so the store can review your order. If you already paid, send the screenshot without paying again.` };
    default:
      return null;
  }
}

async function catalogFor(storeId) {
  const response = await fetch(`${PORTAL}/api/menu-data?mode=customer`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error("Customer menu could not be loaded");
  const catalog = await response.json();
  const store = catalog.stores.find(entry => entry.id === storeId);
  if (!store) throw new OrderInputError("That branch is unavailable for online orders.");
  const blocked = storeOrderingStatusMessage(store.customer_ordering_status);
  if (blocked) throw new OrderInputError(blocked.message);
  const items = withBranchMenuAvailability(catalog.items, storeId, catalog.categories,
    catalog.itemStoreAvailability, catalog.categoryStoreAvailability, catalog.itemStoreStock)
    .filter(item => item.is_available !== false && isMenuItemAvailableAtBranch(item) && !isPromoMenuItem(item) && !item.is_variable_price);
  return { ...catalog, items };
}

function optionSelections(catalog, storeId, item, requested) {
  const groups = (Array.isArray(item.variants) ? item.variants : []).filter(group => {
    const groupKey = key(group.name || group.groupName || group.label || group.id);
    return isOptionGroupVisibleOn(group, "customer") && !catalog.optionGroupStoreAvailability.some(
      rule => rule.store_id === storeId && rule.group_key === groupKey && rule.is_available === false
    );
  });
  const selected = [];
  for (const name of requested) {
    const matches = groups.flatMap(group => {
      const groupKey = key(group.name || group.groupName || group.label || group.id);
      return (group.options || []).filter(option => key(option.name) === key(name)
        && option.isAvailable !== false && option.is_available !== false
        && !catalog.optionSelectionStoreAvailability.some(rule => rule.store_id === storeId &&
          rule.group_key === groupKey && rule.option_key === key(option.name) && rule.is_available === false))
        .map(option => ({ group, option }));
    });
    if (matches.length !== 1) throw new OrderInputError(`“${name}” is unavailable or ambiguous for ${item.name}. Check the options in the customer portal.`);
    const { group, option } = matches[0];
    if (selected.some(entry => entry.groupId === group.id && entry.id === option.id)) {
      throw new OrderInputError(`Choose each option only once for ${item.name}.`);
    }
    selected.push({ id: option.id, name: option.name, price: Number(option.price) || 0, groupId: group.id, groupName: group.name });
  }
  for (const group of groups) {
    const count = selected.filter(entry => entry.groupId === group.id).length;
    const limit = Number(group.maxSelection ?? group.max_selection ?? group.maxSelections ?? group.max_selections);
    if (group.isRequired && count === 0) {
      const choices = (group.options || []).filter(o => o.isAvailable !== false && o.is_available !== false).map(o => o.name).join(", ");
      throw new OrderInputError(`Choose ${group.name} for ${item.name}.${choices ? ` Menu options: ${choices}.` : ""}`);
    }
    if (count > (group.isMultiSelect ? limit >= 1 ? Math.floor(limit) : Infinity : 1)) {
      throw new OrderInputError(`Too many options for ${group.name} on ${item.name}.`);
    }
  }
  return selected;
}

async function quote(storeId, requested) {
  const catalog = await catalogFor(storeId);
  let cents = 0;
  const items = requested.map(line => {
    const matches = catalog.items.filter(item => key(item.name) === key(line.name));
    if (matches.length !== 1) throw new OrderInputError(`“${line.name}” is unavailable or could not be matched. Please use the exact menu name.`);
    const item = matches[0];
    const selectedOptions = optionSelections(catalog, storeId, item, line.options);
    const unitCents = Math.round(Number(item.price) * 100) + selectedOptions.reduce((sum, o) => sum + Math.round(o.price * 100), 0);
    if (!Number.isSafeInteger(unitCents) || unitCents <= 0) throw new OrderInputError(`Please use the customer portal for ${item.name}.`);
    cents += unitCents * line.quantity;
    return { id: item.id, name: item.name, category: item.category, unitPrice: unitCents / 100,
      quantity: line.quantity, variantDetails: selectedOptions.map(o => o.name).join(", "), selectedOptions };
  });
  return { items, total: cents / 100 };
}

function parseCart(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length || lines.length > 10 || text.length > 1500) throw new OrderInputError("Send up to 10 item lines per order.");
  return lines.map(line => {
    const [entry, ...options] = line.split("|").map(field => field.trim());
    const match = /^(\d{1,2})\s*(?:x|×)\s+(.{1,120})$/i.exec(entry);
    if (!match || Number(match[1]) < 1 || Number(match[1]) > 25 || options.length > 12 || options.some(o => !o)) {
      throw new OrderInputError("Please use quantity x menu item, followed by any options.");
    }
    return { name: match[2], quantity: Number(match[1]), options };
  });
}

function metaImageUrl(value) {
  const url = new URL(value);
  const allowed = /^(?:[a-z0-9-]+\.)*fbcdn\.net$|^lookaside\.fbsbx\.com$/i.test(url.hostname);
  if (url.protocol !== "https:" || !allowed || url.username || url.password || url.port) throw new OrderInputError("Please attach the payment screenshot directly in Messenger.");
  return url;
}

async function saveProof(attachment, draft) {
  let url;
  try { url = metaImageUrl(attachment.payload?.url); }
  catch { throw new OrderInputError("Please attach the payment screenshot directly in Messenger."); }
  let response;
  const signal = AbortSignal.timeout(10000);
  for (let i = 0; i < 3; i++) {
    response = await fetch(url, { redirect: "manual", signal });
    if (response.status < 300 || response.status >= 400) break;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) throw new OrderInputError("Please reattach the payment screenshot.");
    url = metaImageUrl(new URL(location, url));
  }
  const type = response.headers.get("content-type")?.split(";")[0];
  const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[type];
  if (!response.ok || !ext || !response.body) {
    await response.body?.cancel();
    throw new OrderInputError("Please reattach the payment screenshot as a JPG, PNG or WebP image.");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 10 * 1024 * 1024) {
        await reader.cancel();
        throw new OrderInputError("Please send a payment screenshot under 10 MB.");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const body = Buffer.concat(chunks);
  const valid = ext === "jpg" ? body.subarray(0, 3).toString("hex") === "ffd8ff"
    : ext === "png" ? body.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
      : body.toString("ascii", 0, 4) === "RIFF" && body.toString("ascii", 8, 12) === "WEBP";
  if (!valid) throw new OrderInputError("Please reattach a valid payment screenshot.");
  const result = await uploadR2Object({ key: `payment-proofs/messenger/${draft.version}-${randomUUID()}.${ext}`, body, contentType: type });
  return result.url;
}

function paymentMessages(draft) {
  const qrUrl = new URL(branchById.get(draft.details.storeId).qr, PORTAL);
  return [prompt(draft), { attachment: { type: "image", payload: { url: qrUrl.href, is_reusable: true } } }];
}

export async function advanceMessengerOrder(admin, input, turn) {
  const { draft, active, action, starts } = turn;
  const answer = key(input.text);
  const [version, pressed] = action.split(":");
  if (!active) {
    const next = await save(admin, input, draft, starts ? "branch" : "offer", {});
    return next ? [prompt(next)] : [];
  }
  if (pressed && version !== draft.version) return draft.step === "proof" ? paymentMessages(draft) : [prompt(draft)];
  const selection = pressed || answer;
  const details = draft.details;
  const next = async (step, update = {}) => {
    const saved = await save(admin, input, draft, step, { ...details, ...update });
    return saved ? step === "proof" ? paymentMessages(saved) : [prompt(saved)] : [];
  };
  if (["cancel", "cancel order"].includes(selection)) {
    if (draft.step === "proof") return [{ text: "If you have already paid, send your screenshot here or type “Live Chat” for help. If you have not paid, type “Discard order”." }];
    return discard(admin, input, draft);
  }
  if (draft.step === "proof" && selection === "discard order") return discard(admin, input, draft);

  try {
    switch (draft.step) {
      case "offer":
        if (starts || ["2", "option 2"].includes(selection)) return next("branch");
        if (["1", "option 1"].includes(selection)) return [{ text: `You can place your order at ${PORTAL}.` }];
        return [offer()];
      case "branch": {
        const branch = branches.find(b => b.id === selection || key(b.name) === selection || key(b.name + " branch") === selection);
        if (!branch) return [prompt(draft)];
        await catalogFor(branch.id);
        return next("fulfillment", { storeId: branch.id });
      }
      case "fulfillment": {
        const fulfillment = Object.hasOwn(PICKUP_TYPES, selection) ? PICKUP_TYPES[selection] : null;
        return fulfillment ? next(fulfillment === "DELIVERY" ? "address" : "contact", { fulfillment }) : [prompt(draft)];
      }
      case "address":
        return input.text.length >= 8 && input.text.length <= 350 ? next("contact", { address: input.text }) : [prompt(draft)];
      case "contact": {
        const [name, number, extra] = input.text.split("|").map(value => value.trim());
        const phone = number?.replace(/[\s()-]/g, "");
        return !extra && name?.length >= 2 && name.length <= 100 && /^\+?\d{7,15}$/.test(phone || "")
          ? next("cart", { name, phone }) : [prompt(draft)];
      }
      case "cart": {
        const requested = parseCart(input.text);
        const priced = await quote(details.storeId, requested);
        if (prompt({ ...draft, step: "review", details: { ...details, ...priced } }).text.length > 1800) {
          throw new OrderInputError("The order has too many details to review in one message. Please shorten it or use the customer portal.");
        }
        return next("review", { requested, ...priced });
      }
      case "review": {
        if (selection === "edit" || selection === "edit items") return next("cart");
        if (!["confirm", "confirm order"].includes(selection)) return [prompt(draft)];
        const current = await quote(details.storeId, details.requested);
        if (!sameQuote(current, details)) {
          return [{ text: "The menu or price changed. Please review the updated total." }, ...await next("review", current)];
        }
        return next("proof");
      }
      case "proof": {
        const proof = input.attachments?.find(attachment => attachment.type === "image");
        if (!proof) return paymentMessages(draft);
        const current = await quote(details.storeId, details.requested);
        if (!sameQuote(current, details)) throw new OrderInputError("The order availability or price changed. Type “Live Chat” so the store can review your payment.");
        const proofUrl = await saveProof(proof, draft);
        const { data, error } = await admin.rpc("submit_messenger_web_order", {
          p_page_id: input.pageId, p_psid: input.psid, p_version: draft.version, p_proof_url: proofUrl,
        });
        if (error) throw error;
        return [{
          text: `Order ${data.id} was sent to ${branchById.get(details.storeId).name}. The store will verify your QRPH payment and confirm the order.`,
          order: data.created ? data.order : null,
          storeName: branchById.get(details.storeId).name,
        }];
      }
      default:
        return [];
    }
  } catch (error) {
    if (!(error instanceof OrderInputError)) throw error;
    const assistance = draft.step === "proof" ? " If you already paid and need help, type “Live Chat”." : "";
    return [{ text: error.message + assistance }, ...(draft.step === "proof" ? [] : [prompt(draft)])];
  }
}

function sameQuote(current, saved) {
  const snapshot = items => items.map(item => [item.id, item.name, item.quantity, item.unitPrice,
    item.selectedOptions.map(option => [option.groupId, option.id, option.name, option.price])]);
  return current.total === saved.total && JSON.stringify(snapshot(current.items)) === JSON.stringify(snapshot(saved.items));
}

async function discard(admin, input, draft) {
  const { error } = await admin.from("messenger_order_drafts").delete()
    .eq("page_id", input.pageId).eq("psid", input.psid).eq("version", draft.version).eq("step", draft.step);
  if (error) throw error;
  return [{ text: "Order draft closed. Type “Order” whenever you’d like to start again." }];
}
