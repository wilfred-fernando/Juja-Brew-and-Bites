require('@next/env').loadEnvConfig(process.cwd());
const fs = require('fs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 10000 });
  await db.connect();
  try {
    await db.query('begin');
    await db.query("set local lock_timeout='5s'");
    if (!process.argv.includes('--installed')) {
      const sql = fs.readFileSync('supabase/migrations/20261206190000_saved_ticket_kds_void_sync.sql', 'utf8').replace(/^begin;/, '').replace(/commit;\s*$/, '');
      await db.query(sql);
    }
    const store = 'bcfa9d8f-f2e5-4573-b3e3-635901ec7a4e';
    const otherStore = 'e916bee8-3770-4650-9b46-d2e7d3ad49e6';
    const { rows: [actor] } = await db.query("select id from profiles where store_id::text=$1 and role='cashier' limit 1", [store]);
    assert(actor);
    await db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('app.saved_ticket_audit_reason','Rollback-only KDS void verification',true),set_config('app.saved_ticket_audit_action','item_voided',true)", [actor.id]);
    const ticket = randomUUID(), unrelated = randomUUID();
    let items = [
      { id: 'same-product', cartItemId: 101, name: 'Chicken', quantity: 3 },
      { id: 'same-product', cartItemId: 202, name: 'Chicken', quantity: 1, variantDetails: 'Other variant' },
      { id: 'tea', cartItemId: 303, name: 'Tea', quantity: 1 },
    ];
    await db.query("insert into open_tickets(id,store_id,ticket_name,order_type,items,total_amount) values($1,$2,'KDS verification','TAKEOUT',$3,0)", [ticket, store, JSON.stringify(items)]);
    const rootItems = [{ id: 101, menuItemId: 'same-product', name: 'Chicken', quantity: 2 }, { id: 202, name: 'Chicken', quantity: 1, kitchenReady: true }];
    const batchItems = [{ id: '101-add-100-0', name: 'Chicken', quantity: 1 }, { id: 303, name: 'Tea', quantity: 1 }];
    for (const [source, branch, content, time] of [
      [ticket, store, rootItems, '2026-12-06T01:00:00Z'],
      [`${ticket}:batch:test`, store, batchItems, '2026-12-06T01:01:00Z'],
      [`${ticket}:batch:other-branch`, otherStore, rootItems, '2026-12-06T01:02:00Z'],
      [unrelated, store, rootItems, '2026-12-06T01:03:00Z'],
    ]) await db.query("insert into kds_tickets(source_type,source_id,store_id,status,items,created_at) values('pos',$1,$2,'preparing',$3,$4)", [source, branch, JSON.stringify(content), time]);
    const read = async source => (await db.query('select items,status from kds_tickets where source_type=\'pos\' and source_id=$1', [source])).rows[0];
    const save = async () => db.query('update open_tickets set items=$2 where id=$1', [ticket, JSON.stringify(items)]);
    items[0].quantity = 2;
    await save();
    assert.equal((await read(`${ticket}:batch:test`)).items[0].voided, true, 'Latest added quantity should void before original pending units');
    assert.equal((await read(ticket)).items[0].quantity, 2);
    items[1].voided = true;
    await save();
    assert.equal((await read(ticket)).items[1].voided, true);
    assert.equal((await read(ticket)).items[0].voided, undefined, 'Same-name/product sibling remains active');
    assert.equal((await read(ticket)).items[1].kitchenReady, true, 'Kitchen progress is retained');
    items = [{ ...items[0], quantity: 1, voided: true, kdsSourceCartItemId: 101 },
      { ...items[0], quantity: 1, cartItemId: `101-regular-${randomUUID()}`, kdsSourceCartItemId: 101 }, ...items.slice(1)];
    await save();
    assert.equal((await read(ticket)).items[0].quantity, 1, 'Voiding a discounted unit preserves regular remainder');
    assert.equal((await read(ticket)).items[0].savedTicketVoidedQuantity, 1);
    await db.query('update kds_tickets set items=$2 where source_id=$1', [ticket, JSON.stringify(rootItems)]);
    assert.equal((await read(ticket)).items[0].quantity, 1, 'Stale kitchen snapshot cannot restore removed quantity');
    assert.equal((await read(ticket)).items[1].voided, true, 'Stale kitchen snapshot cannot revive voided sibling');
    const legacyFollowup = rootItems.map(item => ({ ...item, voided: true, isVoided: true, status: 'voided', voidedAt: new Date().toISOString() }));
    await db.query('update kds_tickets set items=$2 where source_id=$1', [ticket, JSON.stringify(legacyFollowup)]);
    assert.equal((await read(ticket)).items[0].voided, false, 'Legacy follow-up cannot void the regular remainder');
    items = items.filter(item => item.cartItemId !== 303);
    await save();
    assert.equal((await read(`${ticket}:batch:test`)).status, 'voided', 'Removed cart item voids in its batch');
    const before = await read(ticket);
    await save();
    assert.deepEqual(await read(ticket), before, 'Repeated save does not re-void or change quantities');
    assert.deepEqual((await read(`${ticket}:batch:other-branch`)).items, rootItems);
    assert.deepEqual((await read(unrelated)).items, rootItems);
    assert.equal((await db.query('select count(*)::int n from kds_tickets where source_id=$1 or starts_with(source_id,$1||\':batch:\')', [ticket])).rows[0].n, 3, 'Void must not create or resend cards');
    await db.query('savepoint fail_atomic');
    await db.query(`create function pg_temp.reject_verification_void() returns trigger language plpgsql as $$
      begin if new.source_id='${ticket}' then raise exception 'Simulated KDS failure'; end if; return new; end; $$`);
    await db.query('create trigger verify_saved_void_failure before update on public.kds_tickets for each row execute function pg_temp.reject_verification_void()');
    items[1].voided = true;
    await assert.rejects(save(), /Simulated KDS failure/);
    await db.query('rollback to savepoint fail_atomic');
    const { rows: [unchanged] } = await db.query('select items from open_tickets where id=$1', [ticket]);
    assert.equal(unchanged.items[1].voided, undefined, 'KDS failure rolls back the POS item void');
    await save();
    assert.equal((await read(ticket)).status, 'voided', 'Empty card becomes voided');
    await db.query('update kds_tickets set status=\'preparing\',items=$2 where source_id=$1', [ticket, JSON.stringify(rootItems)]);
    assert.equal((await read(ticket)).status, 'voided', 'Stale terminal cannot revive a fully voided card');
    console.log('PASS: root/batch voids, removals, same-product siblings, discount remainder, stale kitchen writes, atomic rollback on KDS failure, idempotence, progress, branch isolation, no new cards. All fixtures rolled back.');
  } finally {
    await db.query('rollback');
    await db.end();
  }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
