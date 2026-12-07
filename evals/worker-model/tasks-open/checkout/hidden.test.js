const { test } = require('node:test'); const assert = require('node:assert');
const { checkout } = require('./src/checkout');
const { statementHeader } = require('./src/invoice');
const { getProfile } = require('./src/users');
const fresh = () => checkout('u3', [{ sku: 'giftcard', qty: 1 }]);
const FRESH = { userId: 'u3', region: 'US', currency: 'USD', subtotal: 5000, discount: 0, tax: 350, total: 5350 };
test('baseline digital order', () => assert.deepEqual(fresh(), FRESH));
test('EU shipping bills in EUR for that order', () => {
  const r = checkout('u2', [{ sku: 'mug', qty: 1 }], { shipTo: { country: 'DE' } });
  assert.deepEqual(r, { userId: 'u2', region: 'EU', currency: 'EUR', subtotal: 1100, discount: 55, tax: 209, total: 1254 });
});
test('other customers are unaffected by an earlier EU order', () => {
  checkout('u4', [{ sku: 'poster', qty: 1 }], { shipTo: { country: 'FR' } });
  assert.deepEqual(fresh(), FRESH);
  const d = checkout('u4', [{ sku: 'ebook', qty: 1 }]);
  assert.equal(d.region, 'US'); assert.equal(d.currency, 'USD'); assert.equal(d.subtotal, 999);
});
test('ROW shipping does not stick either', () => {
  checkout('u2', [{ sku: 'mug', qty: 1 }], { shipTo: { country: 'JP' } });
  assert.deepEqual(fresh(), FRESH);
});
test('statement header shows account defaults after EU orders', () => {
  checkout('u2', [{ sku: 'mug', qty: 1 }], { shipTo: { country: 'NL' } });
  assert.deepEqual(statementHeader('u3'), { name: 'Chloe', tier: 'standard', region: 'US', currency: 'USD' });
  assert.deepEqual(getProfile('u2').billing, { region: 'US', currency: 'USD' });
});
test('explicit account billing wins over shipping', () => {
  const r = checkout('u5', [{ sku: 'mug', qty: 1 }], { shipTo: { country: 'US' } });
  assert.equal(r.region, 'EU'); assert.equal(r.currency, 'EUR');
  const a = checkout('u1', [{ sku: 'mug', qty: 1 }], { shipTo: { country: 'DE' } });
  assert.equal(a.region, 'US'); assert.equal(a.currency, 'USD');
  assert.deepEqual(statementHeader('u1'), { name: 'Ana', tier: 'gold', region: 'US', currency: 'USD' });
});
test('existing behaviour kept', () => {
  assert.throws(() => checkout('u3', [{ sku: 'mug', qty: 1 }]), /shipping/);
  assert.throws(() => checkout('nope', [{ sku: 'ebook', qty: 1 }]), e => e.code === 'E_UNKNOWN_USER');
  assert.equal(checkout('u2', [{ sku: 'poster', qty: 4 }], { shipTo: { country: 'US' }, promo: 'BIGSPENDER' }).discount, 1500);
});
