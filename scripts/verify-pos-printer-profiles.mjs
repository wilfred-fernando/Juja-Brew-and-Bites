import assert from 'node:assert/strict';
import { savePosPrinterProfile } from '../lib/posPrinterProfiles.mjs';
function database(initial = [], failure = null) {
  const rows = structuredClone(initial);
  return { rows, from(table) {
    assert.equal(table, 'pos_printers');
    const filters = {};
    const query = {
      select() { return this; },
      eq(key, value) { filters[key] = value; return this; },
      async maybeSingle() { return { data: rows.find(row => Object.entries(filters).every(([key, value]) => row[key] === value)), error: failure }; },
      upsert(payload, options) {
        assert.equal(options.onConflict, 'store_id,role');
        this.payload = structuredClone(payload); return this;
      },
      async single() {
        if (failure) return { error: failure };
        const existing = rows.find(row => row.store_id === this.payload.store_id && row.role === this.payload.role);
        if (existing) Object.assign(existing, this.payload);
        else rows.push({ id: `printer-${rows.length}`, ...this.payload });
        return { data: rows.find(row => row.store_id === this.payload.store_id && row.role === this.payload.role) };
      },
    }; return query;
  } };
}
const saved = { id: 'known', store_id: 'pasong', role: 'receipt', transport: 'ble', ble_device_id: 'S423', ble_device_name: 'Receipt', ble_service_uuid: 'custom', is_active: false };
const db = database([saved, { ...saved, id: 'other', store_id: 'diliman' }]);
const payload = { store_id: 'pasong', role: 'receipt', transport: 'ble', ble_device_id: 'new-S423', is_active: true };
await Promise.all([savePosPrinterProfile(db, payload), savePosPrinterProfile(db, payload)]);
assert.equal(db.rows.length, 2, 'Repeated/concurrent saves must reuse the branch role');
assert.equal(db.rows[1].ble_device_id, 'S423', 'Other branches unchanged');
const recovery = database([saved]);
const result = await savePosPrinterProfile(recovery, { ...payload, ble_device_id: null, ble_device_name: 'Default', ble_service_uuid: 'default' });
assert.equal(result.id, saved.id);
assert.equal(result.ble_device_id, saved.ble_device_id);
assert.equal(result.ble_service_uuid, 'custom');
assert.equal(result.is_active, true, 'Inactive saved profile can be recovered');
await assert.rejects(savePosPrinterProfile(database(), { ...payload, ble_device_id: null }), /Choose a Bluetooth printer/);
await assert.rejects(savePosPrinterProfile(database([], new Error('Offline')), payload), /Offline/);
console.log('PASS: duplicate/racing saves, inactive and empty-screen recovery, pairing preservation, branch isolation and error propagation.');

const source = (await import('node:fs')).readFileSync('app/pos/page.jsx', 'utf8');
const loadBody = source.slice(source.indexOf('  async function loadPrinters(sid)'), source.indexOf('  async function loadBarPrinterCategories('));
let loaded;
const client = { from() { return { select() { return this; }, eq() { return this; }, then(resolve) { return Promise.resolve({ data: [{ ...saved, is_active: true }] }).then(resolve); } }; } };
const load = new Function('getLocalSnapshot','setLocalSnapshot','supabase','setPrinterConfig','setPrinterForm','createPrinterProfiles','warmBluetoothPrinterDeviceCache','printerMediaKey','showToast','console',loadBody+';return loadPrinters;')(
 async()=>{throw Error('Android cache unavailable')}, async()=>{throw Error('Cache write failed')}, client,
 value=>{loaded=value}, ()=>{}, value=>value, ()=>new Promise(()=>{}), ()=>'', ()=>{throw Error('Unexpected server error')}, {warn(){}}
);
await load('pasong');
assert.equal(loaded.receipt.id, saved.id, 'Remote saved printer must load despite broken local cache and unfinished Bluetooth discovery');
console.log('PASS: printer profiles load with Android cache failures without waiting for discovery.');
