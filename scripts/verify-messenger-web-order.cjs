const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const ts = require("typescript");
const vm = require("node:vm");
require("@next/env").loadEnvConfig(process.cwd());

async function verifyChat() {
  const storeId = "bcfa9d8f-f2e5-4573-b3e3-635901ec7a4e";
  let draft;
  let submissions = 0;
  const exportsObject = {};
  const modules = {
    "node:crypto": { randomUUID },
    "@/lib/giftCertificatePaymentQr": { GIFT_CERTIFICATE_PAYMENT_BRANCHES: [
      { id: storeId, name: "Pasong Tamo", qr: "/payment-qr/qrph_pasong-tamo.jpg" },
    ] },
    "@/lib/menuVisibility": { isOptionGroupVisibleOn: group => group.show_customer !== false && group.isAvailable !== false && group.is_available !== false },
    "@/lib/menuPromos": { isPromoMenuItem: () => false },
    "@/lib/menuAvailability.mjs": await import("../lib/menuAvailability.mjs"),
    "@/lib/storeOrderingStatus": { storeOrderingStatusMessage: () => null },
    "@/lib/storage/r2": { uploadR2Object: async ({ contentType }) => {
      assert.equal(contentType, "image/png");
      return { url: "https://example.test/proof.png" };
    } },
  };
  const catalog = {
    stores: [{ id: storeId, customer_ordering_status: "open" }],
    categories: [], itemStoreAvailability: [], categoryStoreAvailability: [], itemStoreStock: [],
    items: [{ id: "item", name: "Choco Java Chip Frappe", price: 90, variants: [
      { id: "size", name: "Size", isRequired: true, options: [{ id: "regular", name: "Regular", price: 0 }, { id: "large", name: "Large", price: 10 }] },
      { id: "extras", name: "Add-ons", isMultiSelect: true, maxSelection: 2, options: [
        { id: "pearls", name: "Pearls", price: 15 },
        { id: "shot", name: "Espresso Shot", price: 25 },
        { id: "cream", name: "Whipped Cream", price: 20 },
        { id: "jelly", name: "Coffee Jelly", price: 20 },
      ] },
      { id: "sugar", name: "Sugar Level", options: [{ id: "none", name: "No Sugar", price: 0 }] },
      { id: "hidden", name: "POS Extras", show_customer: false, options: [{ id: "hidden-option", name: "Hidden Option", price: 1 }] },
    ] }],
    optionGroupStoreAvailability: [{ store_id: storeId, group_key: "sugar level", is_available: false }],
    optionSelectionStoreAvailability: [{ store_id: storeId, group_key: "add-ons", option_key: "coffee jelly", is_available: false }],
  };
  const flavor = { id: "flavor", name: "Flavor", isRequired: true, options: [{ id: "korean", name: "Korean Spicy", price: 0 }] };
  catalog.items.push(
    { id: "wings", name: "Chicken Wings", price: 0, is_available: false, variants: [
      { id: "serving", name: "Variants", isRequired: true, options: [{ id: "2pc", name: "2pcs with rice", price: 139 }] },
      flavor,
    ] },
    { id: "tray", name: "Tray | Chicken Wings", price: 0, variants: [
      { id: "tray-size", name: "Variant", isRequired: true, options: [{ id: "party", name: "Party Tray", price: 1799 }] },
      flavor,
    ] },
  );
  catalog.itemStoreAvailability.push({ item_id: "wings", store_id: storeId, is_available: true });
  const source = fs.readFileSync("lib/messenger/order.js", "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(compiled, { exports: exportsObject, require: name => modules[name], URL, AbortSignal, Buffer,
    fetch: async (url) => String(url).includes("api/menu-data")
      ? Response.json(catalog)
      : new Response(Buffer.from("89504e470d0a1a0a", "hex"), { headers: { "content-type": "image/png" } }),
  });
  const admin = {
    from() {
      let write;
      const query = {
        select: () => query, eq: () => query,
        update: value => { write = value; return query; },
        insert: value => { write = value; return query; },
        maybeSingle: async () => {
          if (write) draft = JSON.parse(JSON.stringify(write));
          return { data: draft };
        },
      };
      return query;
    },
    async rpc(name, data) {
      submissions++;
      assert.equal(name, "submit_messenger_web_order");
      assert.equal(data.p_proof_url, "https://example.test/proof.png");
      assert.equal(draft.step, "proof");
      assert.equal(draft.details.total, 280);
      assert.deepEqual(draft.details.items[0].selectedOptions.map(option => option.id).sort(), ["large", "pearls", "shot"]);
      return { data: { id: "test-order", created: true, order: { id: "test-order" } } };
    },
  };
  async function send(text = "", attachments = []) {
    const input = { text, payload: "", attachments, pageId: "test", psid: "test" };
    const turn = await exportsObject.getMessengerOrderTurn(admin, input);
    const messages = turn && await exportsObject.advanceMessengerOrder(admin, input, turn);
    for (const message of messages || []) assert.equal(message.quick_replies, undefined);
    return messages;
  }
  assert.equal(await send("Hello"), null);
  const [offer] = await send("How do I order?");
  assert.match(offer.text, /customer portal/);
  assert.match(offer.text, /Order here with JujaBot/);
  assert.equal(await send("What is the weather?"), null);
  assert.match((await send("2"))[0].text, /Which branch/);
  await send("Pasong Tamo");
  assert.match((await send("For pickup po"))[0].text, /What name/);
  assert.match((await send("Test Customer"))[0].text, /contact number/);
  await send("09123456789");
  catalog.itemStoreStock.push({ item_id: "wings", store_id: storeId, is_available: false });
  assert.match((await send("Chicken wings"))[0].text, /^Chicken Wings is currently unavailable/);
  assert.match((await send("wings 2pc korean spicy"))[0].text, /^Chicken Wings is currently unavailable/);
  catalog.itemStoreStock.pop();
  const [wings] = await send("wings 2pc korean spicy");
  assert.match(wings.text, /I found (?:1 × )?Chicken Wings.*Korean Spicy.*2pcs with rice/);
  assert.match((await send("Yes po"))[0].text, /How many/);
  assert.match((await send("1"))[0].text, /₱139.00/);
  await send("Edit items");
  assert.match((await send("choco java chip"))[0].text, /Choco Java Chip Frappe. Is that correct/);
  assert.match((await send("For delivery po"))[0].text, /delivery address/);
  assert.match((await send("For pickup po"))[0].text, /Is that correct/);
  assert.match((await send("Magkano po lahat?"))[0].text, /give you the total after/);
  assert.match((await send("Yes po"))[0].text, /How many/);
  assert.match((await send("2 po"))[0].text, /Which Size.*Regular.*Large \(\+₱10.00\)/);
  const [options] = await send("Large po");
  assert.match(options.text, /Pearls \(\+₱15.00\)/);
  assert.doesNotMatch(options.text, /Coffee Jelly|Sugar Level|Hidden Option/);
  assert.match((await send("Coffee Jelly"))[0].text, /unavailable/);
  assert.match((await send("Done"))[0].text, /₱200.00/);
  await send("Edit items");
  assert.match((await send("2 large choco java chip with pearls"))[0].text, /2 × Choco Java Chip Frappe \(Pearls, Large\)/);
  assert.match((await send("Yes"))[0].text, /Selected: Pearls/);
  assert.match((await send("Espresso Shot"))[0].text, /Selected: Pearls, Espresso Shot/);
  assert.match((await send("Whipped Cream"))[0].text, /Too many options/);
  assert.match((await send("Done"))[0].text, /₱280.00/);
  const qr = await send("Confirm order");
  assert.match(qr[1].attachment.payload.url, /qrph_pasong-tamo\.jpg$/);
  assert.equal(submissions, 0);
  await send("", [{ type: "image", payload: { url: "https://example.test/proof.png" } }]);
  assert.equal(submissions, 0);
  const [receipt] = await send("", [{ type: "image", payload: { url: "https://scontent.fbcdn.net/proof.png" } }]);
  assert.equal(receipt.order.id, "test-order");
  assert.equal(submissions, 1);
  console.log("Verified order options, branch QR, required variants, proof validation, and order handoff with mocked Messenger and storage.");
}

async function run() {
  const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  const sender = randomUUID();
  const version = randomUUID();
  const submit = (v = version, proof = "https://example.test/proof.png") => db.query(
    "select public.submit_messenger_web_order('test-page', $1, $2, $3) as result", [sender, v, proof],
  );
  async function reject(check, expected) {
    await db.query("savepoint reject_order");
    try { await assert.rejects(check, expected); }
    finally { await db.query("rollback to savepoint reject_order"); }
  }
  try {
    await db.query("begin");
    await db.query("set local lock_timeout = '5s'");
    const existing = await db.query("select to_regclass('public.messenger_order_drafts') as table_name");
    if (!existing.rows[0].table_name) {
      const sql = fs.readFileSync("supabase/migrations/20261217120000_messenger_web_order_checkout.sql", "utf8");
      await db.query(sql.replace(/^begin;\s*/i, "").replace(/commit;\s*$/i, ""));
    }
    const permission = await db.query(`select
      has_function_privilege('authenticated', 'public.submit_messenger_web_order(text,text,uuid,text)', 'EXECUTE') as customer,
      has_function_privilege('service_role', 'public.submit_messenger_web_order(text,text,uuid,text)', 'EXECUTE') as server`);
    assert.deepEqual(permission.rows[0], { customer: false, server: true });
    const stores = await db.query("select id from public.stores where is_active and is_test is not true and customer_ordering_status = 'open' limit 1");
    const storeId = stores.rows[0]?.id;
    assert.ok(storeId, "No open store available for a rollback-only test");
    const { rows: [item] } = await db.query("select id, name, category, price from public.menu_items where price > 0 and is_available limit 1");
    assert.ok(item);
    const amount = Number(item.price);
    const detail = { storeId, fulfillment: "DINEIN", name: "Messenger rollback test",
      phone: "09000000000", total: amount, items: [{ id: item.id, name: item.name, category: item.category, quantity: 1, unitPrice: amount }] };
    await db.query("insert into public.messenger_contacts(psid,page_id) values ($1,'test-page')", [sender]);
    await db.query(`insert into public.messenger_order_drafts(page_id,psid,version,step,details,expires_at)
      values ('test-page',$1,$2,'review',$3, now() + interval '1 hour')`, [sender, version, detail]);
    await db.query("set local role service_role");
    await reject(() => submit(), /confirmed order and QRPH screenshot/);
    await db.query("update public.messenger_order_drafts set step='proof' where psid=$1", [sender]);
    await reject(() => submit(randomUUID()), /expired or changed/);
    await reject(() => submit(version, null), /confirmed order and QRPH screenshot/);
    const { rows: [{ result }] } = await submit();
    assert.equal(result.created, true);
    assert.equal(result.order.store_id, storeId);
    assert.equal(result.order.order_source, "web");
    assert.equal(result.order.status, "pending");
    assert.equal(result.order.payment_status, "submitted");
    assert.equal(result.order.payment_method, "QRPH");
    assert.equal(result.order.dining_option, "ONLINE: DINE-IN");
    assert.equal(result.order.source_metadata.channel, "messenger");
    assert.deepEqual((await submit()).rows[0].result, { id: result.id, created: false });
    const publication = await db.query("select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='web_orders'");
    assert.equal(publication.rowCount, 1);
    console.log("Verified verified-proof gate, pending web order fields, branch, idempotency and POS realtime publication.");
  } finally {
    await db.query("rollback");
    await db.end();
  }
}

verifyChat().then(run).catch(error => { console.error(error.message); process.exitCode = 1; });
