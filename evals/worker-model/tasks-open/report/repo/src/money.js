// Amounts in the CSVs are decimal strings like "12.30"; we work in integer cents.
function toCents(s) {
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`bad amount: ${s}`);
  return Math.round(n * 100);
}

function fmt(cents) {
  const sign = cents < 0 ? '-' : '';
  const a = Math.abs(cents);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

module.exports = { toCents, fmt };
