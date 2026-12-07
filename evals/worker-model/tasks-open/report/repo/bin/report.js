#!/usr/bin/env node
// usage: node bin/report.js <data-dir> [--top N]
const path = require('path');
const { buildReport, formatReport } = require('../src/report');
const args = process.argv.slice(2);
const dir = args[0];
if (!dir) { console.error('usage: report <data-dir> [--top N]'); process.exit(2); }
const t = args.indexOf('--top');
const top = t >= 0 ? Number(args[t + 1]) : undefined;
const rows = buildReport({
  orders: path.join(dir, 'orders.csv'),
  customers: path.join(dir, 'customers.csv'),
  refunds: path.join(dir, 'refunds.csv'),
});
console.log(formatReport(rows, { top }));
