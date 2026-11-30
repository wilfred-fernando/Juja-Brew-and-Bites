import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fetchPosPrinterRouting } from '../lib/posPrinterRouting.mjs';
const groupRows = [{ id: 'bar', name: 'Bar', is_active: true }, { id: 'kitchen', name: 'Kitchen', is_active: true }, { id: 'off', name: 'Bar', is_active: false }];
const categoryRows = [{ id: 'latte', name: 'LATTE (COFFEE)' }, { id: 'tea', name: 'MILK TEA (CHEESECAKE)' }, { id: 'food', name: 'SNACKS' }];
const client = { from(table) { const filters = {}; const q = {
  select() { return this; }, eq(key, value) { filters[key] = value; return this; }, in() { return this; },
  then(resolve) {
    if (table !== 'menu_categories') assert.equal(filters.store_id, 'pasong');
    const data = table === 'pos_printer_groups' ? groupRows : table === 'menu_categories' ? categoryRows : [
      { printer_group_id: 'bar', menu_category_id: 'latte' }, { printer_group_id: 'bar', menu_category_id: 'tea' }, { printer_group_id: 'kitchen', menu_category_id: 'food' },
    ]; return Promise.resolve({ data }).then(resolve);
  },
}; return q; } };
const groups = await fetchPosPrinterRouting(client, 'pasong');
assert.equal(groups.length, 2);
assert.deepEqual(groups[0].categoryNames, ['LATTE (COFFEE)', 'MILK TEA (CHEESECAKE)']);
const source = fs.readFileSync('app/pos/page.jsx', 'utf8');
const extract = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const normalizer = new Function('normalizeLabelLine','reservationReceiptItems','receiptSourceItems', extract('  function normalizeOrderItemRowsForReceipt(', '  function receiptItemsForReceipt(') + ';return normalizeOrderItemRowsForReceipt;')(
  value => String(value || '').trim(), (receipt, rows) => rows, receipt => receipt.items || []);
const receipt = { items: [
  { menuItemId: 'latte-item', name: 'Salted Caramel Latte', category: 'LATTE (COFFEE)' },
  { menuItemId: 'fries-item', name: 'Thin Fries', category: 'SNACKS' },
  { menuItemId: 'tea-item', name: 'Cheesecake Milk Tea', category: 'MILK TEA (CHEESECAKE)' },
] };
const rows = receipt.items.map(item => ({ menu_item_id: item.menuItemId, name: item.name, quantity: 1, gross_sales: 100 }));
const normalized = normalizer(rows, receipt);
const builder = new Function('normalizeLabelLine','getLineCategoryId','selectedOptionReceiptLines','formatCupLabelDateTime','shortReceiptNumber', extract('function buildCupLabels(', 'const peso0') + ';return buildCupLabels;')(
  value => String(value || '').trim(), line => line.categoryId, () => [], () => 'DATE', value => value);
const labels = builder({ orderId: 'P2608853', cart: normalized, diningOptionName: 'TABLE 15', barCategoryIds: groups[0].categoryIds, barCategoryNames: groups[0].categoryNames });
assert.equal(labels.length, 2, 'Screenshot receipt should print exactly two drink labels');
assert(labels[0].includes('Salted Caramel Latte') && labels[1].includes('Cheesecake Milk Tea'));
assert(labels.every(label => !label.includes('Thin Fries')));
let actualConfig;
const config = { receipt: { ble_device_id: 'S423' }, cup_label: { ble_device_id: 'CT221B' } };
const queueRef = { current: Promise.resolve() };
let active = 0, maxActive = 0;
const print = new Function('printerWorkRef','loadPrinters','storeId','isBluetoothPrinterConnected','promptPrinterReconnectBeforePrint','printByRole','printerConfig', extract('  async function printByRoleWhenReady(', '  const orderSlipWorkRef') + ';return printByRoleWhenReady;')(
  queueRef, async () => config, 'pasong', async (role, value) => { actualConfig = value; return true; }, () => { throw Error('Unexpected reconnect'); },
  async (role, text, value) => { assert.equal(value, config); active++; maxActive = Math.max(maxActive, active); await new Promise(resolve => setTimeout(resolve, 1)); active--; }, {});
await Promise.all([print('receipt','Receipt'), print('receipt','Order slip'), print('cup_label','Label')]);
assert.equal(actualConfig, config, 'Printing must use freshly loaded profiles, not stale React state');
assert.equal(maxActive, 1, 'Receipt and slip writes must not overlap');
assert(source.indexOf('await Promise.allSettled([loadPrinters(activeStoreId)') < source.indexOf('await fetchData(activeStoreId)'));
console.log('PASS: P2608853 produces two drink labels, fresh category lookup without menu state, branch filtering, fresh printer profiles, serialized writes, setup independent of catalog.');
