// Tier discounts (percent) and promo codes.
const TIER_PCT = { standard: 0, silver: 5, gold: 10 };
const PROMOS = {
  WELCOME5: { pct: 5 },
  BIGSPENDER: { pct: 15, minSubtotal: 10000 },
};

// Best single discount wins; discounts do not stack.
function discountFor(profile, subtotal, promo) {
  let pct = TIER_PCT[profile.tier] || 0;
  const p = promo && PROMOS[promo];
  if (p && (!p.minSubtotal || subtotal >= p.minSubtotal)) pct = Math.max(pct, p.pct);
  return Math.round((subtotal * pct) / 100);
}

module.exports = { discountFor, TIER_PCT, PROMOS };
