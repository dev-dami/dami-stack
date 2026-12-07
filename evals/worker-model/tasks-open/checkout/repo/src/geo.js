// Billing resolution. Customers without an explicit billing profile are billed
// according to where the order ships. Digital-only orders have no shipping
// address and fall back to the customer's billing profile.

const EU = new Set(['DE', 'FR', 'NL', 'BE', 'ES', 'IT', 'AT', 'IE', 'PT', 'FI']);

function regionForCountry(country) {
  if (!country) return null;
  if (country === 'US') return 'US';
  if (EU.has(country)) return 'EU';
  return 'ROW';
}

const CURRENCY = { US: 'USD', EU: 'EUR', ROW: 'USD' };

// Returns the billing { region, currency } to use for this order.
function resolveBilling(profile, shipTo) {
  const billing = profile.billing;
  if (profile.billingSource === 'default') {
    const region = regionForCountry(shipTo && shipTo.country);
    if (region) {
      billing.region = region;
      billing.currency = CURRENCY[region];
    }
  }
  return billing;
}

module.exports = { resolveBilling, regionForCountry };
