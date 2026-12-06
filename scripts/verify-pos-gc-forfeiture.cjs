const { loadEnvConfig } = require('@next/env');
const { Client } = require('pg');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
loadEnvConfig(process.cwd());

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 10000 });
  await db.connect();
  const schema = 'legacy_gc_test_' + randomUUID().replaceAll('-', '');
  try {
    await db.query('BEGIN');
    await db.query('SET LOCAL statement_timeout=20000');
    await db.query(`CREATE SCHEMA ${schema}`);
    for (const table of ['orders', 'order_items', 'profiles', 'vouchers', 'open_tickets', 'web_orders', 'booking_gc_redemptions', 'booking_gc_certificates']) {
      await db.query(`CREATE TABLE ${schema}.${table} (LIKE public.${table} INCLUDING DEFAULTS)`);
    }
    await db.query(`ALTER TABLE ${schema}.orders ADD PRIMARY KEY(id)`);
    await db.query(`ALTER TABLE ${schema}.orders ADD UNIQUE(pos_gc_checkout_key)`);
    await db.query(`ALTER TABLE ${schema}.profiles ADD PRIMARY KEY(id)`);
    await db.query(`CREATE FUNCTION ${schema}.complete_pos_discount_claims(uuid,uuid,text) RETURNS void LANGUAGE sql AS 'SELECT'`);
    const existingGuard = (await db.query("select pg_get_functiondef('public.enforce_pos_gc_payment_ledger()'::regprocedure) definition")).rows[0].definition
      .replace('if sale.id is null or exists(select 1 from public.legacy_physical_gc_redemptions where order_id=sale.id) then return null; end if;', 'if sale.id is null then return null; end if;');
    await db.query(existingGuard.replaceAll('public.', schema + '.').replaceAll("search_path TO 'public'", "search_path TO '" + schema + "'"));
    await db.query(`create constraint trigger enforce_pos_gc_payment_ledger after insert or update on ${schema}.orders deferrable initially deferred for each row execute function ${schema}.enforce_pos_gc_payment_ledger()`);
    const migration = readFileSync('supabase/migrations/20261105090000_legacy_physical_gc_redemption.sql', 'utf8')
      .replace(/^begin;\s*/, '').replace(/commit;\s*$/, '')
      .replaceAll('public.', schema + '.').replaceAll('search_path=public', 'search_path=' + schema);
    await db.query(migration);
    const updated = readFileSync('supabase/migrations/20261206200000_pos_gc_forfeit_unused_value.sql','utf8').replace(/^--[^\n]*\nbegin;\s*/, '').replace(/commit;\s*$/, '').replaceAll('public.', schema + '.').replaceAll("search_path TO 'public'", "search_path TO '" + schema + "'");
    await db.query(updated);
    await db.query(`CREATE TABLE ${schema}.booking_gc_batches(id uuid primary key,booking_id uuid,status text,expires_at timestamptz)`);
    await db.query(`CREATE TABLE ${schema}.booking_reservation_vouchers(booking_id uuid,collection_order_id uuid)`);
    await db.query(`ALTER TABLE ${schema}.booking_gc_redemptions ADD UNIQUE(certificate_id)`);
    const creditHelper=(await db.query("select pg_get_functiondef('public.recognize_reservation_gc_credit(jsonb,jsonb,numeric)'::regprocedure) definition")).rows[0].definition;
    await db.query(creditHelper.replaceAll('public.',schema+'.').replaceAll("search_path TO 'public'","search_path TO '"+schema+"'"));
    const actor = randomUUID(), store = randomUUID();
    await db.query(`INSERT INTO ${schema}.profiles(id,role,store_id) VALUES($1,'cashier',$2)`, [actor, store]);
    await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
    const serial = 'TEST-' + randomUUID();
    const order = { receipt_number: 'TEST-LEGACY', store_id: store, total: '250', net_amount: 250,
      gross_amount: 250, discount_amount: 0, payment_method: 'Legacy Physical GC 100 + Cash 150', items: [],
      source_metadata: { payment_splits: [{ method: 'Legacy Physical GC', amount: 100 }, { method: 'Cash', amount: 150 }] } };
    const items = [{ source_metadata: {}, name: 'Rollback test', quantity: 1, unit_price: 250, line_total: 250, gross_amount: 250, net_amount: 250, discount_amount: 0 }];
    const submit = (key, serials = [serial], draft = order, lines = items) => db.query(`select ${schema}.complete_pos_legacy_gc_sale($1,$2,$3,$4) result`, [key, draft, JSON.stringify(lines), serials]);
    const reject = async (fn, pattern) => {
      await db.query('SAVEPOINT invalid_case');
      await assert.rejects(fn, pattern);
      await db.query('ROLLBACK TO SAVEPOINT invalid_case');
    };
    await reject(() => submit(randomUUID(), [serial, serial.toLowerCase().replaceAll('-', ' ')]), /Duplicate/);
    await reject(() => submit(randomUUID(), ['JUJA-GC-123']), /valid old/);
    await reject(() => submit(randomUUID(), ['---']), /valid old/);
    await reject(() => submit(randomUUID(), [serial], { ...order, store_id: randomUUID() }), /Wrong POS branch/);
    await reject(() => submit(randomUUID(), [serial, 'SECOND', 'THIRD', 'FOURTH']), /not needed/);
    await reject(() => submit(randomUUID(), [serial], { ...order, source_metadata: { payment_splits: [{ method: 'Cash', amount: 250 }] } }), /Payment amounts/);
    // A failure after sale insertion must roll back the order and serial together.
    await db.query(`ALTER TABLE ${schema}.order_items ADD CONSTRAINT test_write_failure CHECK(name<>'FAIL')`);
    await reject(() => submit(randomUUID(), [serial], order, [{ ...items[0], name: 'FAIL' }]), /test_write_failure/);
    assert.equal((await db.query(`select count(*)::int n from ${schema}.orders`)).rows[0].n, 0);
    assert.equal((await db.query(`select count(*)::int n from ${schema}.legacy_physical_gc_redemptions`)).rows[0].n, 0);
    for (const [bill, serials] of [[89,['LOW89']],[150,['LOW150A','LOW150B']]]) {
      const draft={...order,total:String(bill),net_amount:bill,gross_amount:bill,source_metadata:{payment_splits:[{method:'Legacy Physical GC',amount:bill}]}};
      const lines=[{...items[0],unit_price:bill,line_total:bill,gross_amount:bill,net_amount:bill}];
      const result=(await submit(randomUUID(),serials,draft,lines)).rows[0].result;
      assert.equal(Number(result.order.source_metadata.legacy_gc_amount),bill);
      assert.equal(Number(result.order.source_metadata.gc_forfeited_amount),serials.length*100-bill);
      await db.query('SET CONSTRAINTS ALL IMMEDIATE');await db.query('SET CONSTRAINTS ALL DEFERRED');
      await reject(()=>submit(randomUUID(),serials,draft,lines),/already been redeemed/);
    }
    for(const prepaid of [false,true]) {
      const batch=randomUUID(),booking=randomUUID(),cert=randomUUID(),code=('TEST'+randomUUID()).toUpperCase();
      await db.query(`insert into ${schema}.booking_gc_batches values($1,$2,'approved',now()+interval '1 day')`,[batch,booking]);
      await db.query(`insert into ${schema}.booking_gc_certificates(id,batch_id,sequence_number,code,amount,status) values($1,$2,1,$3,100,'active')`,[cert,batch,code]);
      if(prepaid)await db.query(`insert into ${schema}.booking_reservation_vouchers values($1,$2)`,[booking,randomUUID()]);
      const draft={...order,total:'89',net_amount:89,gross_amount:89,payment_method:'JUJA e-GC',source_metadata:{payment_splits:[{method:'JUJA e-GC',amount:89}]}};
      const lines=[{...items[0],unit_price:89,line_total:89,gross_amount:89,net_amount:89}];
      const run=(key,d=draft)=>db.query(`select ${schema}.complete_pos_gc_sale($1,$2,$3,$4) result`,[key,d,JSON.stringify(lines),[code]]);
      await reject(()=>run(randomUUID(),{...draft,source_metadata:{payment_splits:[{method:'JUJA e-GC',amount:100}]}}),/Payment amounts/);
      const key=randomUUID(),result=(await run(key)).rows[0].result;
      assert.equal(Number(result.order.net_amount),prepaid?0:89);
      assert.equal(Number(result.order.source_metadata.gc_forfeited_amount),11);
      if(prepaid)assert.equal(Number(result.order.source_metadata.reservation_recognized_credit),89);
      await db.query('SET CONSTRAINTS ALL IMMEDIATE');await db.query('SET CONSTRAINTS ALL DEFERRED');
      assert.equal((await run(key)).rows[0].result.replayed,true);
      await reject(()=>run(randomUUID()),/no longer available/);
    }
    console.log('PASS: e-GC forfeiture, capped prepaid recognition, full consumption, tender cap, replay and deferred ledger guards.');
    const ticket = randomUUID();
    await db.query(`insert into ${schema}.open_tickets(id,store_id,items,total_amount) values($1,$2,'[]',250)`, [ticket, store]);
    order.source_metadata.open_ticket_id = ticket;
    const key = randomUUID();
    const sale = (await submit(key)).rows[0].result;
    await db.query('SET CONSTRAINTS ALL IMMEDIATE');
    await db.query('SET CONSTRAINTS ALL DEFERRED');
    assert.equal(sale.replayed, false);
    assert.equal((await submit(key)).rows[0].result.replayed, true);
    const ledger = (await db.query(`select * from ${schema}.legacy_physical_gc_redemptions order by serial desc`)).rows;
    assert.equal(ledger.length, 4);
    assert.equal(ledger[0].serial, serial.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    assert.equal(Number(ledger[0].amount), 100);
    assert.equal(ledger[0].order_id, sale.order.id);
    await reject(async () => {
      await db.query(`insert into ${schema}.orders select (jsonb_populate_record(null::${schema}.orders,$1)).*`, [{ ...sale.order, id: randomUUID(), pos_gc_checkout_key: randomUUID() }]);
      await db.query('SET CONSTRAINTS ALL IMMEDIATE');
    }, /matching redemption ledger/);
    delete order.source_metadata.open_ticket_id;
    await reject(() => submit(randomUUID()), /already been redeemed/);
    await reject(() => db.query(`select ${schema}.validate_pos_legacy_gc($1,$2)`, [serial.toLowerCase(), store]), /already been redeemed/);
    await db.query(`update ${schema}.profiles set role='admin' where id=$1`, [actor]);
    await reject(() => submit(randomUUID(), [serial], { ...order, store_id: randomUUID() }), /already been redeemed/);
    await db.query(`update ${schema}.profiles set role='customer' where id=$1`, [actor]);
    await reject(() => submit(randomUUID(), ['UNUSED']), /POS access required/);
    assert.equal((await db.query(`select has_table_privilege('authenticated','${schema}.legacy_physical_gc_redemptions','INSERT') allowed`)).rows[0].allowed, false);
    assert.equal((await db.query(`select has_function_privilege('anon','${schema}.complete_pos_legacy_gc_sale(uuid,jsonb,jsonb,text[],uuid[])','EXECUTE') allowed`)).rows[0].allowed, false);
    console.log('PASS: saved-ticket sale, canonical serials, duplicate and cross-branch reuse rejection, replay, failed-write rollback, payment validation and permissions. All test data rolled back.');
  } finally { await db.query('ROLLBACK'); await db.end(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
