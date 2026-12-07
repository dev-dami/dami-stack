const fs = require('fs');
const { readRecords } = require('./csv');
const { getCustomer } = require('./customers');
const { toCents, fmt } = require('./money');

// Revenue per customer.
//   orders.csv:    id,customer_id,amount,date
//   refunds.csv:   order_id            (optional file; refunded orders are excluded)
//   customers.csv: id,name,country
// Result rows: { customerId, name, country, orders, revenue } with revenue in cents,
// sorted by revenue desc, then name asc, then customerId asc. Orders whose customer
// is missing from the directory are reported under their id with name "(unknown)".
function buildReport({ orders, customers, refunds }) {
  const orderRows = readRecords(fs.readFileSync(orders, 'utf8'));
  const refunded = refunds && fs.existsSync(refunds)
    ? readRecords(fs.readFileSync(refunds, 'utf8')).map(r => r.order_id)
    : [];

  const rows = [];
  for (const o of orderRows) {
    if (refunded.includes(o.id)) continue;
    let row = rows.find(r => r.customerId === o.customer_id);
    if (!row) {
      const c = getCustomer(customers, o.customer_id);
      row = {
        customerId: o.customer_id,
        name: c ? c.name : '(unknown)',
        country: c ? c.country : '',
        orders: 0,
        revenue: 0,
      };
      rows.push(row);
    }
    row.orders += 1;
    row.revenue += toCents(o.amount);
  }

  return rows.sort((a, b) =>
    b.revenue - a.revenue ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
    (a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0));
}

function formatReport(rows, { top } = {}) {
  const shown = top ? rows.slice(0, top) : rows;
  const lines = ['customer\tname\tcountry\torders\trevenue'];
  for (const r of shown) lines.push([r.customerId, r.name, r.country, r.orders, fmt(r.revenue)].join('\t'));
  return lines.join('\n');
}

module.exports = { buildReport, formatReport };
