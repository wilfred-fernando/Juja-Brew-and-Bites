const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
require("@next/env").loadEnvConfig(process.cwd());

async function verifyConversation() {
  const { advanceMessengerBooking, getMessengerBookingTurn } = await import("../lib/messenger/booking.mjs");
  let draft;
  let submissions = 0;
  const admin = {
    from(table) {
      let write;
      const builder = {
        select: () => builder, eq: () => builder, is: () => builder,
        insert: (row) => { write = row; return builder; },
        update: (row) => { write = row; return builder; },
        async maybeSingle() {
          if (table === "function_room_packages") return { data: { id: 1, capacity: 15 } };
          if (table === "function_room_bookings") return { data: { reference_code: "TEST-REF" } };
          if (write) draft = write;
          return { data: draft };
        },
      };
      return builder;
    },
    async rpc(name) {
      if (name === "list_messenger_function_room_blockers") return { data: [] };
      assert.equal(name, "submit_messenger_booking_with_payment");
      assert.equal(draft.details.paymentMethod, "QRPH");
      submissions++;
      draft = { ...draft, booking_id: "test-id", step: "submitted" };
      return { data: "test-id" };
    },
  };
  async function send(text = "", payload = "") {
    const input = { pageId: "page", psid: "customer", text, payload };
    const turn = await getMessengerBookingTurn(admin, input);
    const message = turn && await advanceMessengerBooking(admin, input, turn);
    for (const reply of message?.quick_replies || []) {
      assert.equal(reply.content_type, "text");
      assert.ok(reply.title.length > 0 && reply.title.length <= 20);
      assert.ok(reply.payload.startsWith("JUJA_BOOK:"));
    }
    return message;
  }
  assert.equal(await send("Do you serve coffee?"), null);
  const offer = await send("I want to book the function room");
  assert.match(offer.text, /Pasong Tamo Branch.*Would you like to book now/);
  assert.equal(draft.step, "consent");
  await send("2027-01-30");
  assert.equal(draft.step, "consent");
  assert.equal(submissions, 0);
  await send("", offer.quick_replies[0].payload);
  const date = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const slots = await send(date);
  assert.match(slots.text, /Choose a three-hour slot/);
  await send("", slots.quick_replies[0].payload);
  await send("Package 1");
  assert.match((await send("19")).text, /up to 18 guests/);
  await send("10");
  await send("Birthday");
  await send("Test Customer");
  await send("09000000000");
  const payment = await send("booking@example.test");
  assert.match(payment.text, /Cash or QRPH/);
  assert.match((await send("Card")).text, /Cash or QRPH/);
  const review = await send("", payment.quick_replies[1].payload);
  assert.match(review.text, /₱1,000 via QRPH/);
  assert.match(review.text, /Submit for Admin review/);
  await send("yes");
  assert.equal(submissions, 0);
  const submit = review.quick_replies[0].payload;
  assert.match((await send("", submit)).text, /Admin review.*TEST-REF/);
  assert.match((await send("", submit)).text, /TEST-REF/);
  assert.equal(submissions, 1);
  console.log("Verified Messenger conversation from opt-in through customer review and retry.");
}

async function verify() {
  const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  const query = (sql, values) => db.query(sql, values);
  const one = async (sql, values) => (await query(sql, values)).rows[0];
  const submit = (sender, version) => one("select public.submit_messenger_booking_with_payment('test-page', $1, $2) id", [sender, version]);
  async function rejects(operation, message) {
    await query("savepoint expected_error");
    try {
      await assert.rejects(operation, message);
    } finally {
      await query("rollback to savepoint expected_error");
    }
  }
  const day = new Date(Date.now() + 180 * 86400000).toISOString().slice(0, 10);
  const details = {
    date: day, start: `${day}T14:00:00+08:00`, package: 1, guests: 3,
    name: "Messenger Rollback Test", event: "Test", phone: "09000000000", email: "booking@example.test", paymentMethod: "QRPH",
  };
  async function draft(step) {
    const sender = randomUUID();
    await query("insert into public.messenger_contacts(psid, page_id) values ($1, 'test-page')", [sender]);
    const { version } = await one(
      "insert into public.messenger_booking_drafts (page_id, psid, step, details) values ('test-page', $1, $2, $3) returning version",
      [sender, step, details],
    );
    return { sender, version };
  }
  try {
    await query("begin");
    await query("set local lock_timeout = '5s'");
    const migration = readFileSync("supabase/migrations/20261202130000_messenger_booking_requests.sql", "utf8");
    if (!(await one("select to_regclass('public.messenger_booking_drafts') is not null present")).present) {
      await query(migration.replace(/^begin;\s*/i, "").replace(/commit;\s*$/i, ""));
    }
    if (!(await one("select to_regprocedure('public.submit_messenger_booking_with_payment(text,text,uuid)') is not null present")).present) {
      const paymentMigration = readFileSync("supabase/migrations/20261202140000_messenger_booking_payment_and_notification.sql", "utf8");
      await query(paymentMigration.replace(/^begin;\s*/i, "").replace(/commit;\s*$/i, ""));
    }
    assert.equal((await one("select has_function_privilege('authenticated', 'public.submit_messenger_booking_with_payment(text,text,uuid)', 'EXECUTE') allowed")).allowed, false);
    assert.equal((await one("select has_function_privilege('service_role', 'public.submit_messenger_booking_with_payment(text,text,uuid)', 'EXECUTE') allowed")).allowed, true);
    const unconfirmed = await draft("consent");
    await rejects(() => submit(unconfirmed.sender, unconfirmed.version), /Review the booking details first/);
    const first = await draft("review");
    const second = await draft("review");
    await query("set local role service_role");
    await query("select set_config('request.jwt.claim.role', 'service_role', true)");
    const { id } = await submit(first.sender, first.version);
    assert.equal((await submit(first.sender, first.version)).id, id);
    const booking = await one("select status, payment_status, payment_method, created_via, created_by_name, reference_code from public.function_room_bookings where id = $1", [id]);
    assert.equal(booking.status, "pending");
    assert.equal(booking.payment_status, "waiting_for_payment");
    assert.equal(booking.payment_method, "QRPH");
    assert.equal(booking.created_via, "messenger");
    assert.equal(booking.created_by_name, "JujaBot");
    assert.ok(booking.reference_code);
    const claimEmail = () => query(`update public.function_room_bookings
      set messenger_review_email_claimed_at = now()
      where id = $1 and messenger_review_email_claimed_at is null`, [id]);
    assert.equal((await claimEmail()).rowCount, 1);
    assert.equal((await claimEmail()).rowCount, 0);
    await rejects(() => submit(second.sender, second.version), /overlap|buffer|unavailable/i);
    assert.deepEqual((await one("select details from public.messenger_booking_drafts where psid = $1", [first.sender])).details, {});
    console.log("Verified pending booking, selected payment method, single email claim, retry handling, and overlap rejection.");
  } finally {
    await query("rollback");
    await db.end();
  }
}

verifyConversation().then(verify).catch((error) => {
  console.error(error.message, error.position, error.internalPosition, error.where);
  process.exitCode = 1;
});
