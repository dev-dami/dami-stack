// Sales tax / VAT by billing region, as basis points.
const RATES_BP = { US: 700, EU: 2000, ROW: 0 };

function taxFor(amount, region) {
  const bp = RATES_BP[region] ?? RATES_BP.US;
  return Math.round((amount * bp) / 10000);
}

module.exports = { taxFor, RATES_BP };
