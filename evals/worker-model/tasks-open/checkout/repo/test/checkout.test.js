const { test } = require('node:test');
const assert = require('node:assert');
const { checkout } = require('../src/checkout');

test('gold US customer gets 10% and US tax', () => {
  const r = checkout('u1', [{ sku: 'mug', qty: 2 }], { shipTo: { country: 'US' } });
  assert.deepEqual(r, { userId: 'u1', region: 'US', currency: 'USD', subtotal: 2400, discount: 240, tax: 151, total: 2311 });
});

test('promo beats lower tier discount', () => {
  const r = checkout('u2', [{ sku: 'poster', qty: 4 }], { shipTo: { country: 'US' }, promo: 'BIGSPENDER' });
  assert.equal(r.discount, 1500);
});

test('digital order needs no shipping address', () => {
  const r = checkout('u3', [{ sku: 'ebook', qty: 1 }]);
  assert.equal(r.currency, 'USD');
  assert.equal(r.total, 999 + 70);
});

test('physical order requires shipping', () => {
  assert.throws(() => checkout('u3', [{ sku: 'mug', qty: 1 }]), /shipping/);
});
