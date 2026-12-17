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
const cartHelp = `What would you like to order? You can type your order naturally, like “2 large Choco Java Chip”. For several items, send one per line.\nMenu: ${MENU}`;
const draftQuery = (admin, input) => admin.from("messenger_order_drafts")
  .select("*").eq("page_id", input.pageId).eq("psid", input.psid);

class OrderInputError extends Error {}
class MissingOption extends OrderInputError {
  constructor(group, itemName, options) {
    super(`Which ${group} would you like for ${itemName}?${options.length ? ` Available choices: ${options.join(", ")}.` : ""}`);
  }
}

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
    text: `You can order two ways:\n1. Order in the customer portal: ${PORTAL}\n2. Order here with JujaBot and pay via QRPH. Type 2 to start.`,
  };
}

function prompt(draft) {
  const { step, details } = draft;
  switch (step) {
    case "offer":
      return offer();
    case "branch":
      return { text: "Which branch would you like to order from, Pasong Tamo or Diliman?" };
    case "fulfillment":
      return { text: "How would you like to receive your order? Type Pickup, Dine-in, or Delivery." };
    case "address":
      return { text: "Please send your complete delivery address, including a nearby landmark if available." };
    case "contact":
      return { text: details.name ? "What is your contact number?" : "What name should we put on your order?" };
    case "cart":
      return { text: details.itemPrompt || cartHelp };
    case "review": {
      const lines = details.items.map(item => `${item.quantity} × ${item.name}${item.variantDetails ? ` (${item.variantDetails})` : ""} · ${money(Math.round(item.unitPrice * 100) * item.quantity)}`);
      const delivery = details.fulfillment === "DELIVERY" ? "\nDelivery availability and any delivery fee will be confirmed by the store." : "";
      return {
        text: `${branchById.get(details.storeId).name} · ${details.fulfillment}\n${lines.join("\n")}\nFood and drink total: ${money(Math.round(details.total * 100))}${delivery}\nType “Confirm order” to get the QRPH code, or “Edit items” to change your order.`,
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
  const availableOptions = group => {
    const groupKey = key(group.name || group.groupName || group.label || group.id);
    return (group.options || []).filter(option => option.isAvailable !== false && option.is_available !== false
      && !catalog.optionSelectionStoreAvailability.some(rule => rule.store_id === storeId &&
        rule.group_key === groupKey && rule.option_key === key(option.name) && rule.is_available === false));
  };
  const selected = [];
  for (const name of requested) {
    const matches = groups.flatMap(group => {
      return availableOptions(group).filter(option => key(option.name) === key(name))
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
      const choices = availableOptions(group).map(option => option.name);
      if (!choices.length) throw new OrderInputError(`${item.name} is currently unavailable with its required ${group.name}.`);
      throw new MissingOption(group.name, item.name, choices);
    }
    if (count > (group.isMultiSelect ? limit >= 1 ? Math.floor(limit) : Infinity : 1)) {
      throw new OrderInputError(`Too many options for ${group.name} on ${item.name}.`);
    }
  }
  return selected;
}

async function quote(storeId, requested) {
  const catalog = await catalogFor(storeId);
  return priceCart(catalog, storeId, requested);
}

function priceCart(catalog, storeId, requested) {
  let cents = 0;
  const items = requested.map(line => {
    const matches = catalog.items.filter(item => line.itemId ? item.id === line.itemId : key(item.name) === key(line.name));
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
  const lines = text.split(/[\n;,]|\s+and\s+(?=\d+\s)/i).map(line => line.trim()).filter(Boolean);
  if (!lines.length || lines.length > 10 || text.length > 1500) throw new OrderInputError("Send up to 10 item lines per order.");
  return lines.map(line => {
    const [entry, ...options] = line.split("|").map(field => field.trim());
    const cleaned = entry.replace(/^(?:(?:pa[ -]?order|(?:i(?:'d| would) like))\s+(?:(?:po|ng)\s+)*)/i, "")
      .replace(/\s+po[.!?]*$/i, "").trim();
    const match = /^(\d{1,3})(?:\s*(?:x|×)\s*|\s+(?:pcs?\s+)?)(.+)$/i.exec(cleaned);
    const name = match ? match[2] : cleaned;
    const quantity = match ? Number(match[1]) : null;
    if (!name || name.length > 120 || (quantity !== null && (quantity < 1 || quantity > 25)) ||
      options.length > 12 || options.some(o => !o)) throw new OrderInputError("Please send the item name and a quantity from 1 to 25.");
    return { name, quantity, options };
  });
}

const menuKey = value => key(value).normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim()
  .replace(/\bchoco(?:late)?\b/g, "chocolate");

function editDistance(left, right) {
  let row = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (const [i, letter] of [...left].entries()) {
    const next = [i + 1];
    for (const [j, other] of [...right].entries()) {
      next.push(Math.min(next[j] + 1, row[j + 1] + 1, row[j] + (letter === other ? 0 : 1)));
    }
    row = next;
  }
  return row[right.length];
}

function nearestItem(items, name) {
  const query = menuKey(name);
  if (query.length < 3) return null;
  const ranked = items.flatMap(item => {
    const canonical = menuKey(item.name);
    if (query === canonical) return [{ item, distance: 0 }];
    const options = (Array.isArray(item.variants) ? item.variants : [])
      .filter(group => isOptionGroupVisibleOn(group, "customer"))
      .flatMap(group => group.options || []);
    const candidates = [{ term: query }];
    for (const option of options) {
      const label = menuKey(option.name);
      if (!label) continue;
      if (query.startsWith(label + " ")) candidates.push({ term: query.slice(label.length + 1), inlineOption: option.name });
      if (query.endsWith(" " + label)) candidates.push({ term: query.slice(0, -label.length - 1), inlineOption: option.name });
    }
    const words = canonical.split(" ");
    const matches = candidates.flatMap(({ term, inlineOption }) => {
      if (term === canonical) return [{ item, distance: 0.25, inlineOption }];
      const tokens = term.split(" ");
      if (tokens.length >= 2 && tokens.every(token => words.includes(token))) {
        return [{ item, distance: 0.5 + Math.max(0, words.length - tokens.length) * 0.1, inlineOption }];
      }
      const distance = editDistance(term, canonical);
      if (distance > Math.min(4, Math.floor(Math.max(term.length, canonical.length) / 4))) return [];
      return [{ item, distance: distance + 1, inlineOption }];
    }).sort((a, b) => a.distance - b.distance);
    return matches.slice(0, 1);
  }).sort((a, b) => a.distance - b.distance);
  return ranked[0] && (ranked.length === 1 || ranked[0].distance < ranked[1].distance) ? ranked[0] : null;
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
  const selection = (pressed || answer).replace(/\s+po[.!?]*$/i, "").replace(/[.!?]+$/, "");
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
    const deliveryChoice = selection.replace(/^for\s+/, "");
    const newFulfillment = Object.hasOwn(PICKUP_TYPES, deliveryChoice) ? PICKUP_TYPES[deliveryChoice] : null;
    if (newFulfillment && ["fulfillment", "address", "contact", "cart", "review"].includes(draft.step)) {
      const resume = draft.step === "fulfillment" ? "contact" : draft.step === "address" ? details.afterAddress || "contact" : draft.step;
      return newFulfillment === "DELIVERY" && !details.address
        ? await next("address", { fulfillment: newFulfillment, afterAddress: resume })
        : await next(resume, { fulfillment: newFulfillment, address: newFulfillment === "DELIVERY" ? details.address : "" });
    }
    if (/^(?:total|how much(?: is the total)?|magkano(?: (?:po )?(?:lahat|total))?)$/.test(selection) && draft.step === "cart") {
      return [{ text: "I’ll give you the total after we confirm the items, quantities, and required options." }, prompt(draft)];
    }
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
        return [prompt(draft)];
      }
      case "address":
        return input.text.length >= 8 && input.text.length <= 350
          ? next(details.afterAddress || "contact", { address: input.text, afterAddress: null }) : [prompt(draft)];
      case "contact": {
        if (!details.name) {
          const name = input.text.trim();
          return name.length >= 2 && name.length <= 100 && /\p{L}/u.test(name) && !/[|\r\n]/.test(name)
            ? next("contact", { name }) : [prompt(draft)];
        }
        const phone = selection.replace(/[\s()-]/g, "");
        return /^\+?\d{7,15}$/.test(phone) ? next("cart", { phone }) : [prompt(draft)];
      }
      case "cart": {
        const catalog = await catalogFor(details.storeId);
        return await collectCart(catalog, draft, input.text, selection, next);
      }
      case "review": {
        if (selection === "edit" || selection === "edit items") return next("cart", { requested: [], pendingItem: null, itemQueue: [], itemPrompt: "" });
        if (selection === "add item" || selection === "add items") return next("cart", { pendingItem: null, itemQueue: [], itemPrompt: "" });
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

async function collectCart(catalog, draft, text, selection, next) {
  const { details } = draft;
  const requested = details.requested || [];
  const queue = details.itemQueue || [];
  const pending = details.pendingItem;
  const ask = (item, itemPrompt, itemQueue = queue, accepted = requested) =>
    next("cart", { pendingItem: item, itemPrompt, itemQueue, requested: accepted });

  async function propose(line, rest, accepted) {
    const match = nearestItem(catalog.items, line.name);
    if (!match) return ask({ ...line, phase: "clarify" },
      `I couldn’t find a clear match for “${line.name}”. Could you type the item name again? Menu: ${MENU}`, rest, accepted);
    const options = [...line.options];
    if (match.inlineOption && !options.some(o => key(o) === key(match.inlineOption))) options.push(match.inlineOption);
    const item = { ...line, itemId: match.item.id, name: match.item.name, options, phase: "confirm" };
    const label = `${item.quantity ? `${item.quantity} × ` : ""}${item.name}${options.length ? ` (${options.join(", ")})` : ""}`;
    return ask(item, `I found ${label}. Is that correct? Reply yes, or type the corrected item.`, rest, accepted);
  }

  async function complete(item) {
    const current = catalog.items.find(entry => entry.id === item.itemId);
    if (!current) return ask({ ...item, phase: "clarify" }, `${item.name} is now unavailable. What would you like instead?`);
    if (!item.quantity) return ask({ ...item, phase: "quantity" }, `How many ${item.name} would you like?`);
    try {
      optionSelections(catalog, details.storeId, current, item.options);
    } catch (error) {
      if (!(error instanceof OrderInputError)) throw error;
      return ask({ ...item, phase: "option", options: error instanceof MissingOption ? item.options : [] }, error.message);
    }
    const accepted = [...requested, { itemId: item.itemId, name: item.name, quantity: item.quantity, options: item.options }];
    if (queue.length) return propose(queue[0], queue.slice(1), accepted);
    const priced = priceCart(catalog, details.storeId, accepted);
    const summary = prompt({ ...draft, step: "review", details: { ...details, ...priced } }).text;
    if (summary.length > 1800) throw new OrderInputError("The order is too long to review here. Please shorten it or use the customer portal.");
    return next("review", { requested: accepted, ...priced, pendingItem: null, itemQueue: [], itemPrompt: "" });
  }

  if (!pending) {
    const lines = parseCart(text);
    if (requested.length + lines.length > 10) throw new OrderInputError("Please keep the order to 10 item lines.");
    return propose(lines[0], lines.slice(1), requested);
  }
  if (pending.phase === "quantity") {
    const amount = /^(\d{1,2})(?:\s*(?:pcs?|pieces?))?$/.exec(selection);
    return amount && Number(amount[1]) >= 1 && Number(amount[1]) <= 25
      ? complete({ ...pending, quantity: Number(amount[1]) }) : [prompt(draft)];
  }
  if (pending.phase === "option") {
    if (!selection || selection.length > 120) return [prompt(draft)];
    const updated = { ...pending, options: [...pending.options, selection] };
    const item = catalog.items.find(entry => entry.id === pending.itemId);
    if (item) {
      try { optionSelections(catalog, details.storeId, item, updated.options); }
      catch (error) {
        if (!(error instanceof OrderInputError)) throw error;
        if (!(error instanceof MissingOption)) return [{ text: error.message }, prompt(draft)];
      }
    }
    return complete(updated);
  }
  if (pending.phase === "confirm" && /^(?:yes|y|oo|opo|correct|tama|confirm|okay|ok)$/.test(selection)) return complete(pending);
  if (/^(?:no|hindi|wrong)$/.test(selection)) return ask({ ...pending, phase: "clarify" }, "Which menu item did you mean?");
  const [correction, ...more] = parseCart(text);
  if (requested.length + queue.length + more.length + 1 > 10) throw new OrderInputError("Please keep the order to 10 item lines.");
  return propose({ ...correction, quantity: correction.quantity ?? pending.quantity }, [...more, ...queue], requested);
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
