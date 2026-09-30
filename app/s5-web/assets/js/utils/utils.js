// s5-web/assets/js/components/utils/utils.js
export function normalizeNodeKey(id) {
  if (!id) return null;
  return id.toString().replace(/^0x/i, '').toUpperCase();
}
