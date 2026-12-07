const { getProfile } = require('./users');

// Header block printed on account statements (not per-order receipts).
function statementHeader(userId) {
  const p = getProfile(userId);
  return { name: p.name, tier: p.tier, region: p.billing.region, currency: p.billing.currency };
}

module.exports = { statementHeader };
