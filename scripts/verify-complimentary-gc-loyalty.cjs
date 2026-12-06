const {loadEnvConfig}=require('@next/env');const {Client}=require('pg');const {randomUUID}=require('crypto');const {readFileSync}=require('fs');const assert=require('assert/strict');loadEnvConfig(process.cwd());
(async()=>{const db=new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false}});await db.connect();const s='gift_points_'+randomUUID().replaceAll('-','');try{await db.query('begin');await db.query('set local statement_timeout=15000');await db.query('create schema '+s);
for(const t of ['orders','web_orders','loyalty_members','loyalty_point_award_events','booking_gc_redemptions','booking_gc_certificates','booking_gc_batches'])await db.query('create table '+s+'.'+t+' (like public.'+t+' including defaults)');
const cols=(await db.query('select table_name,column_name from information_schema.columns where table_schema=$1 and is_nullable=$2',[s,'NO'])).rows;for(const col of cols)await db.query('alter table '+s+'.'+col.table_name+' alter column \"'+col.column_name+'\" drop not null');
await db.query('alter table '+s+'.loyalty_point_award_events add unique(source_type,source_id)');
await db.query('create function '+s+'.booking_order_excludes_loyalty('+s+'.orders) returns boolean language sql as $$ select false $$');
await db.query('create function '+s+'.juja_points_after_stamp_exclusion(uuid,text,uuid,numeric) returns numeric language sql as $$ select $4 $$');
let sql=readFileSync('supabase/migrations/20261206210000_complimentary_gc_no_loyalty.sql','utf8').replace(/^begin;\s*/,'').replace(/commit;\s*$/,'').replaceAll('public.',s+'.').replaceAll('search_path=public','search_path='+s).replaceAll("search_path TO 'public'","search_path TO '"+s+"'").replace("notify pgrst,'reload schema';",'');await db.query(sql);
for(const source of ['order','web_order'])for(const [purpose,bill,gc,requested,expected] of [['complimentary',89,89,3.56,0],['complimentary',150,100,6,2],['paid',150,100,6,6],['complimentary',150,100,2,0]]){
const member=randomUUID(),id=randomUUID(),batch=randomUUID(),cert=randomUUID();
await db.query('insert into '+s+'.loyalty_members(id,customer_name,"Points balance","Available points") values($1,$2,0,0)',[member,'Rollback test']);
await db.query('insert into '+s+'.booking_gc_batches(id,stock_purpose,amount) values($1,$2,100)',[batch,purpose]);
await db.query('insert into '+s+'.booking_gc_certificates(id,batch_id,sequence_number,code,amount) values($1,$2,1,$3,100)',[cert,batch,cert]);
if(source==='order')await db.query('insert into '+s+'.orders(id,receipt_number,net_amount,source_metadata) values($1,$2,$3,$4)',[id,id,bill,{gc_amount:gc}]);
else await db.query('insert into '+s+'.web_orders(id,items,total,gc_amount) values($1,$4,$2,$3)',[id,bill,gc,'[]']);
await db.query('insert into '+s+'.booking_gc_redemptions(certificate_id,'+(source==='order'?'order_id':'web_order_id')+',receipt_number,cashier_id,store_id,amount) values($1,$2,$3,$4,$5,100)',[cert,id,id,randomUUID(),randomUUID()]);
const fn=source==='order'?'award_loyalty_points_for_order':'award_loyalty_points_for_web_order';
const run=()=>db.query('select row_to_json(r) result from '+s+'.'+fn+'($1,$2,$3,$4) r',[id,member,requested,bill]);
assert.equal(Number((await run()).rows[0].result['Points balance']),expected);assert.equal(Number((await run()).rows[0].result['Points balance']),expected);
}
console.log('PASS: POS and web complimentary GC exclusions, no points on forfeited value, mixed paid balance, paid GC eligibility, existing exclusions and idempotent retry. Rolled back.');
}finally{await db.query('rollback');await db.end()}})().catch(e=>{console.error(e.message);process.exitCode=1});
