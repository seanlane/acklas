/** Read `newKey`, else copy a legacy `oldKey` forward and drop the old entry. */
export function readMigratedItem(storage, newKey, oldKey) {
  if (!storage) return null;
  try {
    const current = storage.getItem(newKey);
    if (current != null && current !== '') return current;
    const legacy = storage.getItem(oldKey);
    if (legacy == null || legacy === '') return current;
    storage.setItem(newKey, legacy);
    storage.removeItem(oldKey);
    return legacy;
  } catch {
    return null;
  }
}
