const { getProfile } = require('./users');
const { product } = require('./catalog');
const { resolveBilling } = require('./geo');
const { discountFor } = require('./discounts');
const { taxFor } = require('./tax');

// items: [{ sku, qty }]; opts: { shipTo: { country }, promo }
// Returns { userId, region, currency, subtotal, discount, tax, total } in minor units.
function checkout(userId, items, opts = {}) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('empty cart');
  const profile = getProfile(userId);
  const needsShipping = items.some(i => !product(i.sku).digital);
  if (needsShipping && !(opts.shipTo && opts.shipTo.country)) throw new Error('shipping address required');
  const billing = resolveBilling(profile, needsShipping ? opts.shipTo : null);
  const { region, currency } = billing;

  let subtotal = 0;
  for (const { sku, qty } of items) {
    if (!Number.isInteger(qty) || qty <= 0) throw new Error(`bad qty for ${sku}`);
    subtotal += product(sku).price[currency] * qty;
  }
  const discount = discountFor(profile, subtotal, opts.promo);
  const tax = taxFor(subtotal - discount, region);
  return { userId, region, currency, subtotal, discount, tax, total: subtotal - discount + tax };
}

module.exports = { checkout };
