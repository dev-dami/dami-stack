const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { buildReport, formatReport } = require('../src/report');
const d = path.join(__dirname, '..', 'data');
const files = { orders: path.join(d, 'orders.csv'), customers: path.join(d, 'customers.csv'), refunds: path.join(d, 'refunds.csv') };

test('sample report', () => {
  assert.deepEqual(buildReport(files), [
    { customerId: 'c1', name: 'Ana', country: 'US', orders: 2, revenue: 1225 },
    { customerId: 'c2', name: 'Smith, Jr.', country: 'GB', orders: 1, revenue: 550 },
    { customerId: 'c9', name: '(unknown)', country: '', orders: 1, revenue: 100 },
  ]);
});

test('format', () => {
  assert.equal(formatReport(buildReport(files), { top: 1 }), 'customer\tname\tcountry\torders\trevenue\nc1\tAna\tUS\t2\t12.25');
});
