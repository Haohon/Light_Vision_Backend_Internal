function cleanParliamentName(val) {
  if (!val) return 'Unknown';
  let str = String(val).trim();
  str = str.replace(/^P\.?\s*\d+\s*/i, '').replace(/^PARLIMEN\s+/i, '').trim();
  if (!str) return 'Unknown';
  return str.replace(/\w\S*/g, (txt) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase());
}

console.log(cleanParliamentName('Parlimen Bandar Tun Razak'));
console.log(cleanParliamentName('Parlimen Seputeh'));
console.log(cleanParliamentName('Seputeh'));
console.log(cleanParliamentName('PARLIMEN BUKIT BINTANG 2'));
console.log(cleanParliamentName('Parlimen Kepong '));
