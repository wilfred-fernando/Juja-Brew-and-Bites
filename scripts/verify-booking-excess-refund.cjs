const {loadEnvConfig}=require('@next/env');
const {Client}=require('pg');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
loadEnvConfig(process.cwd());
async function main(){
  const db=new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false},connectionTimeoutMillis:10000});
  await db.connect();let checks=0;
  const query=(sql,args=[])=>db.query(sql,args);
  const one=async(sql,args=[]) => (await query(sql,args)).rows[0];
  const reject=async(sql,args,pattern)=>{await query('savepoint reject_case');let error;try{await query(sql,args);}catch(e){error=e;}
    await query('rollback to savepoint reject_case');assert.ok(error,'Expected rejection: '+sql+' pattern '+pattern);assert.match(error.message,pattern);checks++;};
  try{
    await query('begin');await query("set local lock_timeout='5s'");await query("set local statement_timeout='20s'");
    if(true){
      const migration=fs.readFileSync('supabase/migrations/20261216120000_booking_excess_advance_refund.sql','utf8').replace(/^begin;\s*/,'').replace(/commit;\s*$/,'');
      try { await query(migration); } catch (e) { console.error("Migration position",e.position, migration.slice(Math.max(0, Number(e.position)-160), Number(e.position)+160)); throw e; }
    }
    const actor=await one("select p.id,s.id store_id from public.profiles p cross join public.stores s where lower(p.role)='super_admin' and coalesce(s.store_name,s.name,'') ilike '%Pasong Tamo%' limit 1");
    assert.ok(actor);const store=String(actor.store_id);
    await query("select set_config('request.jwt.claim.sub',$1,true)",[actor.id]);
    await query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:actor.id,role:'authenticated'})]);
    const shift='test-fee-receipt-'+randomUUID();
    await query("insert into public.cashier_pos(id,store_id,cashier_id,mode,cash_total,created_at) values($1,$2,$3,'open',0,now()-interval '1 second')",[shift,store,actor.id]);
    let day=20;
    const seed=async(extra={})=>(await one('select public.create_manual_booking($1::json) b',[JSON.stringify({
      customer_name:'ROLLBACK FEE RECEIPT TEST',event_type:'Verification',business_date:`2043-03-${day}`,start_at:`2043-03-${day++}T10:00:00+08:00`,
      duration_hours:3,extension_hours:0,package_id:1,guest_count:1,contact_number:'0000000000',email:'rollback@example.invalid',
      deposit_amount:1000,payment_status:'waiting_for_payment',payment_method:'QRPH',status:'pending',...extra})])).b;
    const b=await seed();
    assert.equal((await one('select count(*)::int n from public.booking_reservation_vouchers where booking_id=$1',[b.id])).n,0);checks++;
    await query("update public.function_room_bookings set status='confirmed',payment_status='approved' where id=$1",[b.id]);
    const v=await one('select * from public.booking_reservation_vouchers where booking_id=$1',[b.id]);
    assert.ok(v.collection_order_id);checks++;
    const fee=await one('select * from public.orders where id=$1',[v.collection_order_id]);
    assert.equal(Number(fee.total),1000);assert.equal(fee.payment_method,'QRPH');checks+=2;
    assert.ok(fee.receipt_number && fee.receipt_sequence>0);checks++;
    assert.equal(fee.cashier_id,actor.id);assert.equal(fee.store_id,store);checks+=2;
    assert.equal((await one('select count(*)::int n from public.order_items where order_id=$1',[fee.id])).n,1);checks++;
    await query("update public.function_room_bookings set payment_status='approved' where id=$1",[b.id]);
    const retry=(await one('select public.ensure_booking_reservation_receipt($1) v',[b.id])).v;
    assert.equal(retry.collection_order_id,fee.id);checks++;
    await reject("update public.orders set status='refunded' where id=$1",[fee.id],/cancellation/);

    const draft={receipt_number:'TEST-EXCESS-'+randomUUID(),order_number:'TEST',store_id:store,total:850,net_amount:850,gross_amount:850,discount_amount:0,subtotal:850,discount:0,items:[{name:'Final bill',quantity:1,unitPrice:850}],payment_method:'Reservation Fee Applied',source_metadata:{payment_splits:[{method:'Reservation Fee Applied',amount:850}]}};
    const lines=[{source_metadata:{},name:'Final bill',quantity:1,unit_price:850,line_total:850,gross_amount:850,discount_amount:0,net_amount:850}];
    const key=randomUUID();const args=[key,b.id,JSON.stringify(draft),JSON.stringify(lines)];
    const sql='select public.complete_pos_booking_sale($1,$2,$3::jsonb,$4::jsonb) sale';
    await reject(sql,[key,b.id,JSON.stringify({...draft,source_metadata:{payment_splits:[{method:'Reservation Fee Applied',amount:1000}]}}),JSON.stringify(lines)],/Payment breakdown/);
    for(const bill of [0,1000,1500]){
      await query('savepoint alternative_bill');
      const payments=[...(bill>0?[{method:'Reservation Fee Applied',amount:Math.min(bill,1000)}]:[]),...(bill>1000?[{method:'Cash',amount:bill-1000}]:[])];
      const alternative={...draft,total:bill,net_amount:bill,gross_amount:bill,subtotal:bill,source_metadata:{payment_splits:payments}};
      const alternativeLines=[{...lines[0],unit_price:bill,line_total:bill,gross_amount:bill,net_amount:bill}];
      const test=(await one(sql,[randomUUID(),b.id,JSON.stringify(alternative),JSON.stringify(alternativeLines)])).sale.order;
      assert.equal(Number(test.refund_amount),Math.max(0,1000-bill));assert.equal(Number(test.net_amount),Math.max(0,bill-1000));
      await query('rollback to savepoint alternative_bill');
    }
    const result=(await one(sql,args)).sale;const final=result.order;
    assert.equal(Number(final.net_amount),0);assert.equal(Number(final.refund_amount),150);
    assert.equal(Number(final.source_metadata.reservation_credit),850);assert.equal(Number(final.source_metadata.reservation_advance_total),1000);assert.equal(Number(final.source_metadata.reservation_excess_refund),150);
    assert.deepEqual(final.source_metadata.payment_splits,[]);assert.equal(final.source_metadata.reservation_refund_shift_id,shift);
    assert.equal(Number((await one('select sum(net_amount) n from order_items where order_id=$1',[final.id])).n),0);
    assert.equal((await one(sql,args)).sale.order.id,final.id);
    await reject(sql,[randomUUID(),...args.slice(1)],/already/);
    assert.equal((await one('select count(*)::int n from orders where id=$1',[final.id])).n,1);
    assert.equal(Number((await one('select net_amount from orders where id=$1',[fee.id])).net_amount),1000);
    console.log('PASS: excess advance refund 150, zero additional collection, current shift attribution, original fee preserved, idempotent retry, duplicate settlement rejected. All changes rolled back.');
  }finally{await db.query('rollback');await db.end();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
