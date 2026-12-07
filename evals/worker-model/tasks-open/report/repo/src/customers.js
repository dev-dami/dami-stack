const fs = require('fs');
const { readRecords } = require('./csv');

// Customer directory, cached per file version so edits to the CSV are picked up
// without restarting long-running callers.
const cache = new Map();

function loadCustomers(path) {
  const { mtimeMs } = fs.statSync(path);
  const key = `${path}@${mtimeMs}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const byId = new Map();
  for (const r of readRecords(fs.readFileSync(path, 'utf8'))) {
    byId.set(r.id, { id: r.id, name: r.name, country: r.country });
  }
  cache.set(path, byId);
  return byId;
}

function getCustomer(path, id) {
  return loadCustomers(path).get(id) || null;
}

module.exports = { loadCustomers, getCustomer };
