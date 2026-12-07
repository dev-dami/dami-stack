// Tiny CLI: node index.js <userId> <sku:qty,...> [country] [promo]
const { checkout } = require('./src/checkout');
const [userId, cart, country, promo] = process.argv.slice(2);
if (!userId || !cart) { console.error('usage: node index.js <userId> <sku:qty,...> [country] [promo]'); process.exit(2); }
const items = cart.split(',').map(s => { const [sku, q] = s.split(':'); return { sku, qty: Number(q || 1) }; });
console.log(JSON.stringify(checkout(userId, items, { shipTo: country ? { country } : undefined, promo }), null, 2));
