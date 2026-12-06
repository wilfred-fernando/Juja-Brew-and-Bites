require('@next/env').loadEnvConfig(process.cwd());
const{Client}=require('pg'),fs=require('fs');
const sid='bcfa9d8f-f2e5-4573-b3e3-635901ec7a4e';
const cents=v=>Math.round(Number(v||0)*100),money=v=>Math.round(v)/100;
const day=v=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(v));
(async()=>{const d=new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false},connectionTimeoutMillis:10000});await d.connect();try{await d.query('begin read only');
const orders=(await d.query(`select id,receipt_number,status,created_at,paid_at,updated_at,refunded_at,voided_at,gross_amount,subtotal,discount_amount,discount,net_amount,total,refund_amount,payment_method,source_metadata,source_web_order_id,client_idempotency_key,items from orders where store_id=$1 and coalesce(paid_at,created_at)>='2026-11-30T00:00:00Z'`,[sid])).rows;
const shifts=(await d.query(`select * from cashier_pos where store_id=$1 and created_at>='2026-11-29T16:00:00Z' order by created_at`,[sid])).rows;
const lines=(await d.query(`select i.* from order_items i join orders o on o.id=i.order_id where o.store_id=$1 and coalesce(o.paid_at,o.created_at)>='2026-11-30T00:00:00Z'`,[sid])).rows;
const web=(await d.query(`select id,status,payment_status,total,payment_method,created_at,completed_at,receipt_number from web_orders where store_id=$1::uuid and created_at>='2026-11-30T00:00:00Z'`,[sid])).rows;
const vouchers=(await d.query(`select booking_id,amount,payment_method,collected_at,redeemed_order_id,collection_order_id,shift_id from booking_reservation_vouchers where store_id=$1 and collected_at>='2026-11-30T16:00:00Z'`,[sid])).rows;
const gc=(await d.query(`select id,amount,payment_method,status,created_at from gc_purchases where store_id=$1 and created_at>='2026-11-30T16:00:00Z'`,[sid])).rows;
const biz=o=>{const t=Date.parse(o.paid_at||o.created_at);const prior=shifts.filter(s=>Date.parse(s.created_at)<=t).at(-1);return prior?.mode==='open'?(prior.sales_summary?.businessDate||prior.sales_summary?.business_date||day(prior.created_at)):day(o.paid_at||o.created_at)};
const relevant=orders.filter(o=>biz(o)>='2026-12-01'&&biz(o)<='2026-12-05');
const details=new Map();for(const i of lines){if(!details.has(i.order_id))details.set(i.order_id,[]);details.get(i.order_id).push(i)}
const anomalies=[],summaries={};const paymentDiffs=[],lineDiffs=[];
for(const o of relevant){const date=biz(o),m=o.source_metadata||{},g=cents(o.gross_amount??o.subtotal),di=cents(o.discount_amount),n=cents(o.net_amount??o.total),rf=cents(o.refund_amount),voided=String(o.status).includes('void');const sum=summaries[date]??={receipts:0,gross:0,discount:0,refund:0,net:0,payments:{}};sum.receipts++;if(!voided){sum.gross+=g;sum.discount+=di;sum.refund+=rf;sum.net+=n-rf;}
const rawSplit=m.payment_splits;let splits=Array.isArray(rawSplit)&&rawSplit.length?rawSplit.map(x=>({method:x.method||x.payment_method||x.type||x.name,amount:cents(x.amount??x.value)})):[{method:o.payment_method||'UNKNOWN',amount:n}];const paid=splits.reduce((s,x)=>s+x.amount,0);
if(!voided)for(const p of splits){sum.payments[p.method]=(sum.payments[p.method]||0)+p.amount-(paid?Math.round(rf*p.amount/paid):0)}
const brief={receipt:o.receipt_number,date,status:o.status,payment:o.payment_method,gross:money(g),discount:money(di),net:money(n),refund:money(rf)};
if(Math.abs(g-di-n)>1)anomalies.push({...brief,kind:'header_math',difference:money(g-di-n),metadata:m});
if(Math.abs(cents(o.total)-n)>1)anomalies.push({...brief,kind:'total_vs_net',total:o.total,metadata:m});
if(Math.abs(paid-n)>1)paymentDiffs.push({...brief,split_total:money(paid),difference:money(paid-n),splits:rawSplit,metadata:m});
const li=details.get(o.id)||[];if(!li.length)anomalies.push({...brief,kind:'missing_item_rows'});const itemNet=li.reduce((s,i)=>s+cents(i.net_amount??i.line_total),0),itemGross=li.reduce((s,i)=>s+cents(i.gross_amount??(Number(i.unit_price)*Number(i.quantity))),0),itemDiscount=li.reduce((s,i)=>s+cents(i.discount_amount),0);
if(Math.abs(itemNet-n)>1)lineDiffs.push({...brief,item_net:money(itemNet),difference:money(itemNet-n),item_gross:money(itemGross),item_discount:money(itemDiscount),metadata:m});
if((o.status==='refunded'&&rf!==n)||rf>n)anomalies.push({...brief,kind:'refund_amount'});
}
const closeReports=shifts.filter(s=>s.mode==='close'&&day(s.sales_summary?.shiftStartedAt||s.created_at)>='2026-12-01').map(s=>{const m=s.sales_summary||{},bd=day(m.shiftStartedAt||s.created_at),start=Date.parse(m.shiftStartedAt),end=Date.parse(s.created_at),included=orders.filter(o=>Date.parse(o.paid_at||o.created_at)>=start&&Date.parse(o.paid_at||o.created_at)<=end);const net=included.reduce((v,o)=>v+cents(o.net_amount??o.total)-cents(o.refund_amount),0);return{date:bd,id:s.id,receipts:included.length,record_net:money(net),snapshot_net:m.netSales,snapshot_payments:money(Object.values(m.payments||{}).reduce((v,n)=>v+cents(n),0)),expected_cash:m.expectedCash,counted_cash:Number(s.cash_total),cash_difference:money(cents(s.cash_total)-cents(m.expectedCash)),start:m.shiftStartedAt,end:s.created_at}});
const duplicateGroups={};for(const o of relevant){const k=o.receipt_number;if(k)(duplicateGroups[k]??=[]).push(o.id)}const duplicateReceipts=Object.entries(duplicateGroups).filter(([,v])=>v.length>1).map(([receipt,ids])=>({receipt,ids}));
const unconvertedWeb=web.filter(w=>['completed','paid','delivered'].includes(w.status)&&!orders.some(o=>o.source_web_order_id===w.id||o.receipt_number===w.receipt_number)).map(w=>({id:w.id,status:w.status,total:w.total,receipt:w.receipt_number,created:w.created_at}));
const duplicateOpens=shifts.filter((s,i)=>s.mode==='open'&&shifts[i-1]?.mode==='open').map(s=>{const prior=shifts[shifts.indexOf(s)-1];const gap=orders.filter(o=>Date.parse(o.paid_at||o.created_at)>=Date.parse(prior.created_at)&&Date.parse(o.paid_at||o.created_at)<Date.parse(s.created_at));return{id:s.id,previous:prior.id,businessDate:day(s.created_at),between:gap.map(o=>({receipt:o.receipt_number,net:o.net_amount??o.total,time:o.paid_at||o.created_at})),net:money(gap.reduce((v,o)=>v+cents(o.net_amount??o.total)-cents(o.refund_amount),0))}});
for(const summary of Object.values(summaries)){for(const k of ['gross','discount','refund','net'])summary[k]=money(summary[k]);summary.payments=Object.fromEntries(Object.entries(summary.payments).map(([k,v])=>[k,money(v)]));}
const vm=require('vm');
const {shiftBusinessDate}=require('../../lib/businessDay.js');
const {enrichReceiptItemRows,receiptItemDetails}=require('../../lib/reports/receiptDetails.js');
const reportSource=fs.readFileSync('lib/reports/salesReports.js','utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'');
const {normalizeSalesData}=vm.runInNewContext(reportSource+';({normalizeSalesData});',{Intl,Date,shiftBusinessDate,enrichReceiptItemRows,receiptItemDetails,bookingReceiptLabel:row=>row.dining_option});
const normalized=normalizeSalesData({orders,orderItems:lines,shiftRecords:shifts});
const currentSales=normalized.sales.filter(s=>s.date>='2026-12-01'&&s.date<='2026-12-05');
const ids=new Set(currentSales.map(s=>s.id));
const currentLines=normalized.lineItems.filter(l=>ids.has(l.orderId));
const productionReportTotals={receiptNet:money(currentSales.reduce((sum,r)=>sum+cents(r.net),0)),itemNet:money(currentLines.reduce((sum,r)=>sum+cents(r.net),0)),refundedLines:currentLines.filter(l=>l.status==='Refunded').map(l=>({receipt:l.orderNumber,name:l.itemName,net:l.net,refund:l.refund})),salesCount:currentSales.length};
console.log('PRODUCTION_REPORT_TOTALS',JSON.stringify(productionReportTotals));
const report={productionReportTotals,generatedAt:new Date().toISOString(),period:'December 1-5, 2026 Manila shift days',branch:'Pasong Tamo',summaries,closeReports,anomalies,paymentDiffs,lineDiffs,duplicateReceipts,unconvertedWeb,duplicateOpens,vouchers,gc};fs.writeFileSync('tmp/pasong-sales-audit-20261206/report.json',JSON.stringify(report,null,2));
console.log(JSON.stringify({summaries,closeReports,anomalies:anomalies.map(({metadata,...rest})=>rest),paymentDiffs:paymentDiffs.map(({metadata,...rest})=>rest),lineDiffs:lineDiffs.map(({metadata,...rest})=>rest),duplicateReceipts,unconvertedWeb,duplicateOpens,vouchers:vouchers.length,gc},null,2));
await d.query('rollback');}finally{await d.end()}})().catch(e=>{console.error(e.stack);process.exitCode=1});
