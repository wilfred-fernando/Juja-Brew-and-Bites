export async function fetchPosPrinterRouting(client, storeId) {
  if (!storeId) throw new Error('Select a POS branch before printing.');
  const { data: groups, error: groupError } = await client.from('pos_printer_groups')
    .select('id,name,is_active').eq('store_id', storeId);
  if (groupError) throw groupError;
  const active = (groups || []).filter(group => group.is_active !== false && /kitchen|^bar$/i.test(String(group.name || '').trim()));
  if (!active.length) return [];
  const { data: links, error: linkError } = await client.from('pos_printer_group_categories')
    .select('printer_group_id,menu_category_id').eq('store_id', storeId).in('printer_group_id', active.map(group => group.id));
  if (linkError) throw linkError;
  const ids = [...new Set((links || []).map(link => link.menu_category_id).filter(Boolean))];
  const categoryResult = ids.length ? await client.from('menu_categories').select('id,name').in('id', ids) : { data: [] };
  if (categoryResult.error) throw categoryResult.error;
  const names = new Map((categoryResult.data || []).map(category => [String(category.id), category.name]));
  return active.map(group => {
    const categoryIds = [...new Set((links || []).filter(link => String(link.printer_group_id) === String(group.id)).map(link => link.menu_category_id).filter(Boolean))];
    return { id: group.id, name: group.name, key: group.name.trim().toLowerCase(), categoryIds,
      categoryNames: categoryIds.map(id => names.get(String(id))).filter(Boolean) };
  });
}
