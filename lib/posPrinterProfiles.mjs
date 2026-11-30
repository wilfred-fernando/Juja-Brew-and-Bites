export async function savePosPrinterProfile(client, payload) {
  if (!payload.store_id || !payload.role) throw new Error('Select a branch and printer role before saving.');
  let next = payload;
  if (payload.transport === 'ble' && !payload.ble_device_id) {
    // A stale/empty settings screen must not erase the branch's saved pairing.
    const { data: saved, error } = await client.from('pos_printers').select('*')
      .eq('store_id', payload.store_id).eq('role', payload.role).maybeSingle();
    if (error) throw error;
    if (!saved?.ble_device_id) throw new Error('Choose a Bluetooth printer before saving this printer group.');
    next = { ...saved, is_active: true };
  }
  const { data, error } = await client.from('pos_printers')
    .upsert(next, { onConflict: 'store_id,role' }).select('*').single();
  if (error) throw error;
  return data;
}
