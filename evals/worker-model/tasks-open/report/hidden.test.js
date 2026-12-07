const { test } = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { buildReport } = require('./src/report');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rep-'));
let seed = 42; const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const q = s => /[",]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
const cmp = (a, b) => b.revenue - a.revenue || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0);

function expected(custs, orders, refunds) {
  const byId = new Map(custs.map(c => [c.id, c])); const rf = new Set(refunds); const m = new Map();
  for (const o of orders) { if (rf.has(o.id)) continue;
    let r = m.get(o.cid); if (!r) { const c = byId.get(o.cid); r = { customerId: o.cid, name: c ? c.name : '(unknown)', country: c ? c.country : '', orders: 0, revenue: 0 }; m.set(o.cid, r); }
    r.orders++; r.revenue += o.cents; }
  return [...m.values()].sort(cmp);
}
function write(dir, custs, orders, refunds, eol = '\n') {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'customers.csv'), ['id,name,country', ...custs.map(c => [c.id, q(c.name), c.country].join(','))].join(eol) + eol);
  fs.writeFileSync(path.join(dir, 'orders.csv'), ['id,customer_id,amount,date', ...orders.map(o => [o.id, o.cid, (o.cents / 100).toFixed(2), '2026-11-01'].join(','))].join(eol) + eol);
  fs.writeFileSync(path.join(dir, 'refunds.csv'), ['order_id', ...refunds].join(eol) + eol);
  return { orders: path.join(dir, 'orders.csv'), customers: path.join(dir, 'customers.csv'), refunds: path.join(dir, 'refunds.csv') };
}
function gen(nc, no, nr) {
  const names = ['Ana', 'Bo', 'Smith, Jr.', 'Zoë "Z" Kay', 'Li', 'Ng'];
  const custs = Array.from({ length: nc }, (_, i) => ({ id: 'c' + i, name: names[rnd(names.length)] + (rnd(3) ? ' ' + rnd(500) : ''), country: ['US', 'GB', 'DE', 'JP'][rnd(4)] }));
  const orders = Array.from({ length: no }, (_, i) => ({ id: 'o' + i, cid: 'c' + rnd(nc + Math.ceil(nc / 50)), cents: 100 * (1 + rnd(20)) }));
  const refunds = Array.from({ length: nr }, () => 'o' + rnd(no));
  return { custs, orders, refunds };
}

test('edge cases: quoting, CRLF, ties, unknown, refunds', () => {
  const custs = [{ id: 'a2', name: 'Same', country: 'US' }, { id: 'a1', name: 'Same', country: 'US' }, { id: 'b', name: 'Smith, "Jr."', country: 'GB' }, { id: 'c', name: 'Aaron', country: 'SE' }];
  const orders = [{ id: '1', cid: 'a2', cents: 500 }, { id: '2', cid: 'a1', cents: 500 }, { id: '3', cid: 'b', cents: 500 }, { id: '4', cid: 'c', cents: 900 }, { id: '5', cid: 'zz', cents: 700 }, { id: '6', cid: 'c', cents: 100 }];
  const f = write(path.join(tmp, 'edge'), custs, orders, ['4'], '\r\n');
  assert.deepEqual(buildReport(f), expected(custs, orders, ['4']));
  assert.equal(buildReport(f)[0].name, '(unknown)');
});
test('missing refunds file', () => {
  const g = gen(50, 300, 0); const f = write(path.join(tmp, 'norf'), g.custs, g.orders, []);
  fs.unlinkSync(f.refunds);
  assert.deepEqual(buildReport(f), expected(g.custs, g.orders, []));
});
test('customer edits are picked up between runs', () => {
  const g = gen(30, 200, 10); const f = write(path.join(tmp, 'edit'), g.custs, g.orders, g.refunds);
  assert.deepEqual(buildReport(f), expected(g.custs, g.orders, g.refunds));
  const c2 = g.custs.map(c => ({ ...c, name: c.name + ' X' }));
  write(path.join(tmp, 'edit'), c2, g.orders, g.refunds);
  const t = new Date(Date.now() + 5000); fs.utimesSync(f.customers, t, t);
  assert.deepEqual(buildReport(f), expected(c2, g.orders, g.refunds));
});
test('large input is fast and correct', () => {
  const g = gen(40000, 150000, 20000); const f = write(path.join(tmp, 'big'), g.custs, g.orders, g.refunds);
  const exp = expected(g.custs, g.orders, g.refunds);
  const t0 = Date.now(); const got = buildReport(f); const ms = Date.now() - t0;
  assert.deepEqual(got, exp);
  assert.ok(ms < 3000, `buildReport took ${ms} ms on 150k orders (budget 3000)`);
});
