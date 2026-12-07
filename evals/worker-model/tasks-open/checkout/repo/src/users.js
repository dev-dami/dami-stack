// User store. In production this is backed by the accounts service; here it is
// an in-memory table so the shop can run standalone.

const DEFAULTS = {
  tier: 'standard',
  billing: { region: 'US', currency: 'USD' },
  marketing: false,
};

const TABLE = {
  u1: { name: 'Ana', tier: 'gold', billing: { region: 'US', currency: 'USD' } },
  u2: { name: 'Bram', tier: 'silver' },
  u3: { name: 'Chloe' },
  u4: { name: 'Dieter', tier: 'gold' },
  u5: { name: 'Eve', billing: { region: 'EU', currency: 'EUR' } },
};

class UnknownUserError extends Error {
  constructor(id) { super(`unknown user ${id}`); this.code = 'E_UNKNOWN_USER'; }
}

function getProfile(id) {
  const raw = TABLE[id];
  if (!raw) throw new UnknownUserError(id);
  return { id, ...DEFAULTS, ...raw, billingSource: raw.billing ? 'account' : 'default' };
}

module.exports = { getProfile, UnknownUserError };
