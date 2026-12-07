// Product catalog. Prices are integer minor units (cents) per currency.
const PRODUCTS = {
  mug:      { name: 'Mug',            digital: false, price: { USD: 1200, EUR: 1100 } },
  poster:   { name: 'Poster',         digital: false, price: { USD: 2500, EUR: 2300 } },
  ebook:    { name: 'E-book',         digital: true,  price: { USD: 999,  EUR: 899 } },
  giftcard: { name: 'Gift card $50',  digital: true,  price: { USD: 5000, EUR: 4600 } },
};

function product(sku) {
  const p = PRODUCTS[sku];
  if (!p) throw new Error(`unknown sku ${sku}`);
  return p;
}

module.exports = { product, PRODUCTS };
