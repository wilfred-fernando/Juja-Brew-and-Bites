import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { buildReceiptCorrection as buildCorrection, applyReceiptCorrections, receiptPaymentSplits } from "../lib/reports/receiptCorrections.js";
import { enrichReceiptItemRows, receiptItemDetails } from "../lib/reports/receiptDetails.js";
import { buildShiftDiscountBreakdown } from "../lib/posDiscountBreakdown.js";
import { bookingReceiptLabel } from "../lib/bookings/posBookingDisplay.mjs";

const paymentMethods = ["Cash", "Card", "QRPH", "GCash", "QRPH - Bukupay", "QRPH - GrabPay", "GIFT CERTIFICATE"];
const buildReceiptCorrection = (context, draft) => buildCorrection({ paymentMethods, ...context }, draft);

const businessDay = readFileSync(new URL("../lib/businessDay.js", import.meta.url), "utf8").replace(/^export /gm, "");
const { shiftBusinessDate } = vm.runInNewContext(`${businessDay}; ({shiftBusinessDate});`, { Intl, Date });
const reportSource = readFileSync(new URL("../lib/reports/salesReports.js", import.meta.url), "utf8").replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, "");
const reports = vm.runInNewContext(`${reportSource}; ({normalizeSalesData,getSalesSummary,getProductSalesReport,getCategorySalesReport,getPaymentReport,getCashierReport,getDiscountReport});`,
  { Intl, Date, shiftBusinessDate, enrichReceiptItemRows, receiptItemDetails, buildShiftDiscountBreakdown, bookingReceiptLabel });

const payout={id:'excess',status:'paid',receipt_number:'TEST-EXCESS',created_at:'2026-12-16T10:00:00Z',paid_at:'2026-12-16T10:00:00Z',store_id:'branch',gross_amount:0,total:0,net_amount:0,discount_amount:0,refund_amount:150,payment_method:'Reservation Fee Applied',source_metadata:{reservation_excess_refund:150,payment_splits:[]}};
const rows=reports.normalizeSalesData({orders:[payout]}).sales;
assert.equal(rows[0].net,-150);assert.equal(reports.getSalesSummary(rows).net,-150);assert.equal(reports.getSalesSummary(rows).cash,-150);
const payment=reports.getPaymentReport(rows)[0];assert.equal(payment.paymentMethod,'Cash');assert.equal(payment.refunds,150);assert.equal(payment.net,-150);
const pos=readFileSync('app/pos/page.jsx','utf8');
const start=pos.indexOf('  const shiftSummary = useMemo(() => {');const end=pos.indexOf('  useEffect(() => {',start);
const splitStart=pos.indexOf('function paymentSplitEntries(');const splitEnd=pos.indexOf('\nfunction ',splitStart+10);
const splitFunction=pos.slice(splitStart,splitEnd);
const fn=new Function('receiptRows','receiptItemRows','startingCash','activeShiftStartMs','gcCashCollected','reservationCollections','reservationSummary','reservationExtra','useMemo','formatDate','receiptDisplayTimestamp','coerceReceiptTimestamp','buildShiftDiscountBreakdown','const normalizePaymentMethodName = value => String(value || \"\");\n'+splitFunction+'\n'+pos.slice(start,end)+';return shiftSummary;');
const summary=fn([{...payout,receipt_number:'TEST',gross_sales:0,total_collected:0,net_sales:0,payment_type:payout.payment_method}],[],5000,null,0,[],{total:0,payments:{QRPH:0,Cash:0}},{cash:0,payments:{Cash:0,QRPH:0,Card:0}},cb=>cb(),()=> '2026-12-16',r=>r.paid_at,x=>new Date(x),()=>[]);
assert.equal(summary.netSales,-150);assert.equal(summary.cashRefunds,150);assert.equal(summary.expectedCash,4850);assert.equal(summary.payments.Cash,-150);
console.log('PASS: excess refunds reduce current-day Admin net sales, payment report, POS shift sales and expected cash exactly once.');
