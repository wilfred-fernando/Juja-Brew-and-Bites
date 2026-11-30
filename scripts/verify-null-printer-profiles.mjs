import assert from 'node:assert/strict';
import fs from 'node:fs';
import { getCupLabelSize, printerMediaKey } from '../lib/printerLabelSize.mjs';
for (const config of [null, undefined, {}]) {
  assert.equal(getCupLabelSize(config).key, '50x40');
  assert.equal(getCupLabelSize(config, 'ct221b').key, '53x40');
  assert.equal(printerMediaKey(config), 'cup_label');
}
assert.equal(getCupLabelSize({ label_size: '50x30' }, 'ct221b').key, '50x30');
const page = fs.readFileSync('app/pos/page.jsx', 'utf8');
const code = page.slice(page.indexOf('function inferPrinterModel('), page.indexOf('function normalizeBluetoothUuid('));
const dependencies = {
  getCupLabelSize, normalizeBluetoothUuid: value => String(value || '').toLowerCase(),
  CLABEL_CT221B_MODEL_NAME: 'Clabel CT221B label printer',
  CLABEL_CT221B_SERVICE_UUID: 'clabel-service', CLABEL_CT221B_CHARACTERISTIC_UUID: 'clabel-characteristic',
  NIIMBOT_BLE_SERVICE_UUID: 'niimbot-service', NIIMBOT_BLE_CHARACTERISTIC_UUID: 'niimbot-characteristic',
  DEFAULT_BLUETOOTH_PRINTER_SERVICE_UUID: 'receipt-service', DEFAULT_BLUETOOTH_PRINTER_CHARACTERISTIC_UUID: 'receipt-characteristic',
  PRINTER_ROLE_LABELS: { receipt: 'Bar', order_slip: 'Kitchen', cup_label: 'Cup Labels' },
  PRINTER_ROLE_DEFAULT_WIDTH: { receipt: 50, order_slip: 58, cup_label: 50 }, THERMAL_PAPER_WIDTH_MM: 50,
};
const profiles = new Function(...Object.keys(dependencies), `${code};return createPrinterProfiles;`)(...Object.values(dependencies));
const empty = profiles({ receipt: null, order_slip: null, cup_label: null });
assert.equal(empty.cup_label.label_size, '50x40');
assert(Object.values(empty).every(profile => profile.enabled === false));
const partial = profiles({ receipt: { id: 'bar', ble_device_name: 'S423', ble_device_id: 'receipt-device' }, order_slip: null, cup_label: null });
assert.equal(partial.receipt.device_id, 'receipt-device');
const saved = profiles({ cup_label: { id: 'cup', ble_device_name: 'CT221B-7500', label_size: '50x40', ble_device_id: 'cup-device' } });
assert.equal(saved.cup_label.device_id, 'cup-device');
assert.equal(saved.cup_label.label_size, '50x40');
console.log('PASS: null/empty profiles load without crashing, receipt pairing preserved, selected Clabel sticker size preserved.');
